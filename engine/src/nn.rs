//! What both models are made of: 7-bit weights read in place, and int8 activations.
//!
//! Weights never expand to f32, so a model works in about 10 MiB. Seven bits let
//! relaxed SIMD multiply sixteen pairs per instruction with the same result everywhere.

use crate::simd::{dot4_i7, fold, load, round, store};
use core::arch::wasm32::*;

#[repr(C, align(16))]
pub struct Aligned<T: ?Sized>(pub T);

/// Reads the arrays of `weights.bin` in the order `export_weights.py` wrote them.
pub struct Reader(pub &'static [u8]);

impl Reader {
    fn bytes(&mut self, len: usize) -> &'static [u8] {
        let (head, rest) = self.0.split_at(len);
        self.0 = rest;
        head
    }

    pub fn floats(&mut self, len: usize) -> &'static [f32] {
        // SAFETY: any bit pattern is a valid f32, and `align_to` only yields aligned ones.
        let (before, floats, after) = unsafe { self.bytes(len * 4).align_to() };
        assert!(before.is_empty() && after.is_empty());
        floats
    }

    pub fn linear(&mut self, inputs: usize, outputs: usize) -> Linear {
        let scale = self.floats(outputs);
        let bias = self.floats(outputs);
        let weight = self.bytes(inputs.next_multiple_of(16) * outputs);
        Linear { inputs, scale, bias, weight }
    }
}

pub fn peak(values: &[f32]) -> f32 {
    fold(values, 1e-9, |peak, v| f32x4_max(peak, f32x4_abs(v)))
}

/// Stored bytes sit this far above the signed value they mean.
pub const ZERO: i32 = 64;

/// Four or more rows of int8, with what it takes to turn dot products back into floats.
pub struct Quantized {
    rows: usize,
    pub width: usize,
    pub data: Vec<i8>,
    /// The float value of one integer step in each row.
    pub steps: Vec<f32>,
    /// What `ZERO` adds to a dot product with each row.
    excess: Vec<i32>,
}

impl Quantized {
    pub fn new<'a>(rows: impl ExactSizeIterator<Item = &'a [f32]>, width: usize) -> Self {
        let mut out = Self::zeros(rows.len(), width);
        for (n, (row, data)) in rows.zip(out.data.chunks_exact_mut(out.width)).enumerate() {
            let peak = peak(row);
            round(row, 127.0 / peak, data, |v| v as i8);
            out.steps[n] = peak / 127.0;
        }
        out.finish()
    }

    /// Kernels take four rows and sixteen columns at a time, so the storage is padded to fit.
    pub fn zeros(rows: usize, width: usize) -> Self {
        let (padded, width) = (rows.next_multiple_of(4), width.next_multiple_of(16));
        Self { rows, width, data: vec![0; padded * width], steps: vec![0.0; padded], excess: vec![0; padded] }
    }

    pub fn finish(mut self) -> Self {
        for (excess, row) in self.excess.iter_mut().zip(self.data.chunks_exact(self.width)) {
            *excess = ZERO * row.iter().map(|&v| v as i32).sum::<i32>();
        }
        self
    }

    #[cfg(not(feature = "quick"))]
    /// Dots every row with `other`, four at a time.
    #[inline(always)]
    pub fn dot<'a>(&'a self, other: &'a [u8]) -> impl Iterator<Item = v128> + 'a {
        self.data.chunks_exact(4 * self.width).enumerate().map(|(n, rows)| self.dot4(n, rows, other))
    }

    #[inline(always)]
    fn dot4(&self, n: usize, rows: &[i8], other: &[u8]) -> v128 {
        let [a, b, c, d] = self.excess.as_chunks::<4>().0[n];
        let sums = i32x4_sub(dot4_i7(rows, other), i32x4(a, b, c, d));
        f32x4_mul(f32x4_convert_i32x4(sums), load(&self.steps.as_chunks::<4>().0[n]))
    }
}

pub struct Linear {
    inputs: usize,
    scale: &'static [f32],
    bias: &'static [f32],
    weight: &'static [u8],
}

impl Linear {
    pub fn run(&self, input: &[f32]) -> Vec<f32> {
        self.run_quantized(&Quantized::new(input.chunks_exact(self.inputs), self.inputs))
    }

    pub fn run_quantized(&self, input: &Quantized) -> Vec<f32> {
        let outputs = self.bias.len();
        let mut out = vec![0.0; input.steps.len() * outputs];
        for (n, out) in out.chunks_exact_mut(4 * outputs).enumerate() {
            let rows = &input.data[n * 4 * input.width..][..4 * input.width];
            for (o, weights) in self.weight.chunks_exact(input.width).enumerate() {
                let sums = f32x4_mul(input.dot4(n, rows, weights), f32x4_splat(self.scale[o]));
                let mut lanes = [0.0; 4];
                store(&mut lanes, f32x4_add(sums, f32x4_splat(self.bias[o])));
                for (row, lane) in lanes.into_iter().enumerate() {
                    out[row * outputs + o] = lane;
                }
            }
        }
        out.truncate(input.rows * outputs);
        out
    }
}

pub fn add(into: &mut [f32], from: &[f32]) {
    into.iter_mut().zip(from).for_each(|(into, from)| *into += from);
}
