//! ViT-Tiny/16 at 384 px, with 7-bit weights read in place and int8 activations.
//!
//! Weights never expand to f32, so the whole model works in about 10 MiB. Seven bits
//! let relaxed SIMD multiply sixteen pairs per instruction with the same result everywhere.

use crate::simd::{dot4_i7, dot4_i16, exp, fold, gelu, load, map, round, store};
use core::arch::wasm32::*;

pub const SIDE: usize = 384;
const PATCH: usize = 16;
const GRID: usize = SIDE / PATCH;
const TOKENS: usize = GRID * GRID + 1;
/// `TOKENS` rounded up to a whole vector.
const PADDED: usize = TOKENS.next_multiple_of(8);
const WIDTH: usize = 192;
const HEADS: usize = 3;
const HEAD: usize = WIDTH / HEADS;
const HIDDEN: usize = WIDTH * 4;
const PIXELS: usize = PATCH * PATCH * 3;
const BLOCKS: usize = 12;

#[repr(C, align(16))]
struct Aligned<T: ?Sized>(T);
static WEIGHTS: &Aligned<[u8]> = &Aligned(*include_bytes!("../weights.bin"));

/// Reads the arrays of `weights.bin` in the order `export_weights.py` wrote them.
struct Reader(&'static [u8]);

impl Reader {
    fn bytes(&mut self, len: usize) -> &'static [u8] {
        let (head, rest) = self.0.split_at(len);
        self.0 = rest;
        head
    }

    fn floats(&mut self, len: usize) -> &'static [f32] {
        // SAFETY: any bit pattern is a valid f32, and `align_to` only yields aligned ones.
        let (before, floats, after) = unsafe { self.bytes(len * 4).align_to() };
        assert!(before.is_empty() && after.is_empty());
        floats
    }

    fn linear(&mut self, inputs: usize, outputs: usize) -> Linear {
        let scale = self.floats(outputs);
        let bias = self.floats(outputs);
        let bytes = self.bytes(inputs * outputs);
        Linear { inputs, scale, bias, weight: bytes }
    }

    fn norm(&mut self) -> Norm {
        Norm { weight: self.floats(WIDTH), bias: self.floats(WIDTH) }
    }
}

fn peak(values: &[f32]) -> f32 {
    fold(values, 1e-9, |peak, v| f32x4_max(peak, f32x4_abs(v)))
}

/// Stored bytes sit this far above the signed value they mean.
const ZERO: i32 = 64;

/// Four or more rows of int8, with what it takes to turn dot products back into floats.
struct Quantized {
    rows: usize,
    width: usize,
    data: Vec<i8>,
    /// The float value of one integer step in each row.
    steps: Vec<f32>,
    /// What `ZERO` adds to a dot product with each row.
    excess: Vec<i32>,
}

impl Quantized {
    fn new<'a>(rows: impl ExactSizeIterator<Item = &'a [f32]>, width: usize) -> Self {
        let mut out = Self::zeros(rows.len(), width);
        for (n, (row, data)) in rows.zip(out.data.chunks_exact_mut(width)).enumerate() {
            let peak = peak(row);
            round(row, 127.0 / peak, data, |v| v as i8);
            out.steps[n] = peak / 127.0;
        }
        out.finish()
    }

    /// Kernels take four rows at a time, so the storage is padded to fit.
    fn zeros(rows: usize, width: usize) -> Self {
        let padded = rows.next_multiple_of(4);
        Self { rows, width, data: vec![0; padded * width], steps: vec![0.0; padded], excess: vec![0; padded] }
    }

    fn finish(mut self) -> Self {
        for (excess, row) in self.excess.iter_mut().zip(self.data.chunks_exact(self.width)) {
            *excess = ZERO * row.iter().map(|&v| v as i32).sum::<i32>();
        }
        self
    }

    /// Dots every row with `other`, four at a time.
    #[inline(always)]
    fn dot<'a>(&'a self, other: &'a [u8]) -> impl Iterator<Item = v128> + 'a {
        self.data.chunks_exact(4 * self.width).enumerate().map(|(n, rows)| self.dot4(n, rows, other))
    }

    #[inline(always)]
    fn dot4(&self, n: usize, rows: &[i8], other: &[u8]) -> v128 {
        let [a, b, c, d] = self.excess.as_chunks::<4>().0[n];
        let sums = i32x4_sub(dot4_i7(rows, other), i32x4(a, b, c, d));
        f32x4_mul(f32x4_convert_i32x4(sums), load(&self.steps.as_chunks::<4>().0[n]))
    }
}

struct Linear {
    inputs: usize,
    scale: &'static [f32],
    bias: &'static [f32],
    weight: &'static [u8],
}

impl Linear {
    fn run(&self, input: &[f32]) -> Vec<f32> {
        self.run_quantized(&Quantized::new(input.chunks_exact(self.inputs), self.inputs))
    }

    fn run_quantized(&self, input: &Quantized) -> Vec<f32> {
        let outputs = self.bias.len();
        let mut out = vec![0.0; input.steps.len() * outputs];
        for (n, out) in out.chunks_exact_mut(4 * outputs).enumerate() {
            let rows = &input.data[n * 4 * self.inputs..][..4 * self.inputs];
            for (o, weights) in self.weight.chunks_exact(self.inputs).enumerate() {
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

struct Norm {
    weight: &'static [f32],
    bias: &'static [f32],
}

impl Norm {
    fn run(&self, input: &[f32]) -> Vec<f32> {
        let mut out = Vec::with_capacity(input.len());
        for row in input.chunks_exact(WIDTH) {
            let mean = row.iter().sum::<f32>() / WIDTH as f32;
            let variance = row.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() / WIDTH as f32;
            let inverse = 1.0 / (variance + 1e-6).sqrt();
            out.extend(
                row.iter().zip(self.weight.iter().zip(self.bias)).map(|(v, (w, b))| (v - mean) * inverse * w + b),
            );
        }
        out
    }
}

/// Self-attention over tokens laid out as `[q | k | v]` per row.
fn attend(qkv: &[f32]) -> Vec<f32> {
    let mut out = vec![0.0; TOKENS * WIDTH];
    let mut query = [0u8; HEAD];
    let mut values = vec![0i16; HEAD * PADDED];
    let mut value_steps = [0.0; HEAD];
    let mut column = [0.0; TOKENS];
    let mut scores = [0.0; PADDED];
    let mut attention = [0i16; PADDED];

    for head in 0..HEADS {
        let pick = |token: usize, part: usize| &qkv[(token * 3 + part) * WIDTH + head * HEAD..][..HEAD];
        let keys = Quantized::new((0..TOKENS).map(|token| pick(token, 1)), HEAD);
        for (d, (values, step)) in values.chunks_exact_mut(PADDED).zip(&mut value_steps).enumerate() {
            for (token, slot) in column.iter_mut().enumerate() {
                *slot = pick(token, 2)[d];
            }
            // Attention sums to about 32767, so 15-bit values cannot overflow an i32.
            let peak = peak(&column);
            round(&column, 16383.0 / peak, values, |v| v as i16);
            *step = peak / 16383.0 / 32767.0;
        }

        for (token, out) in out.chunks_exact_mut(WIDTH).enumerate() {
            let row = pick(token, 0);
            let peak = peak(row);
            round(row, 63.0 / peak, &mut query, |v| (v + ZERO) as u8);
            let scale = f32x4_splat(peak / 63.0 / (HEAD as f32).sqrt());
            for (sums, scores) in keys.dot(&query).zip(scores.as_chunks_mut::<4>().0) {
                store(scores, f32x4_mul(sums, scale));
            }
            let scores = &mut scores[..TOKENS];
            let peak = f32x4_splat(fold(scores, f32::MIN, |a, b| f32x4_max(a, b)));
            map(scores, |v| exp(f32x4_sub(v, peak)));
            // Attention keeps int16: most of its mass can sit in many tiny weights.
            round(scores, 32767.0 / fold(scores, 0.0, |a, b| f32x4_add(a, b)), &mut attention, |v| v as i16);
            let out = out[head * HEAD..][..HEAD].as_chunks_mut::<4>().0.iter_mut();
            for ((values, steps), out) in values.chunks_exact(4 * PADDED).zip(value_steps.as_chunks::<4>().0).zip(out) {
                store(out, f32x4_mul(f32x4_convert_i32x4(dot4_i16(values, &attention)), load(steps)));
            }
        }
    }
    out
}

fn add(into: &mut [f32], from: &[f32]) {
    into.iter_mut().zip(from).for_each(|(into, from)| *into += from);
}

/// Returns how likely an RGB `SIDE` × `SIDE` image is to be NSFW, from 0 to 1.
pub fn nsfw(rgb: &[u8]) -> f32 {
    assert_eq!(rgb.len(), SIDE * SIDE * 3);
    let mut weights = Reader(&WEIGHTS.0);

    let mut patches = Quantized::zeros(GRID * GRID, PIXELS);
    for (patch, out) in patches.data.chunks_exact_mut(PIXELS).enumerate() {
        for (y, out) in out.chunks_exact_mut(PATCH * 3).enumerate() {
            let start = ((patch / GRID * PATCH + y) * SIDE + patch % GRID * PATCH) * 3;
            // The embedding's exported bias accounts for the half step between 128 and 127.5.
            out.iter_mut().zip(&rgb[start..]).for_each(|(out, &p)| *out = (p as i16 - 128) as i8);
        }
    }
    patches.steps.fill(1.0 / 127.5);
    let embedded = weights.linear(PIXELS, WIDTH).run_quantized(&patches.finish());
    let mut x = weights.floats(WIDTH).to_vec();
    x.extend(embedded);
    add(&mut x, weights.floats(TOKENS * WIDTH));

    for block in 0..BLOCKS {
        let (norm1, qkv, proj) = (weights.norm(), weights.linear(WIDTH, 3 * WIDTH), weights.linear(WIDTH, WIDTH));
        let (norm2, fc1, fc2) = (weights.norm(), weights.linear(WIDTH, HIDDEN), weights.linear(HIDDEN, WIDTH));
        let attended = proj.run(&attend(&qkv.run(&norm1.run(&x))));
        add(&mut x, &attended);
        if block == BLOCKS - 1 {
            // Only the class token reaches the head.
            x.truncate(WIDTH);
        }
        let mut hidden = fc1.run(&norm2.run(&x));
        map(&mut hidden, gelu);
        add(&mut x, &fc2.run(&hidden));
    }
    let norm = weights.norm();
    let logits = weights.linear(WIDTH, 2).run(&norm.run(&x));
    1.0 / (1.0 + (logits[1] - logits[0]).exp())
}
