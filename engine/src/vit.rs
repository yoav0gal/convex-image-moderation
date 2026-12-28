//! Marqo/nsfw-image-detection-384, a ViT-Tiny/16 at 384 px.

use crate::nn::{Aligned, Quantized, Reader, ZERO, add, peak};
use crate::simd::{exp, fold, gelu, load, map, round, store, totals};
use core::arch::wasm32::*;

pub const SIDE: usize = 384;
pub const SCORES: usize = 1;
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

static WEIGHTS: &Aligned<[u8]> = &Aligned(*include_bytes!("../weights.bin"));

fn norm(weights: &mut Reader) -> Norm {
    Norm { weight: weights.floats(WIDTH), bias: weights.floats(WIDTH) }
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

/// Dots four int16 rows of `xs`, each `row.len()` apart, with one `row`.
/// `row.len()` must be a multiple of eight.
#[inline(always)]
fn dot4_i16(xs: &[i16], row: &[i16]) -> v128 {
    let width = row.len();
    assert!(width.is_multiple_of(8) && xs.len() >= 4 * width);
    let mut sums = [i32x4_splat(0); 4];
    for at in (0..width).step_by(8) {
        // SAFETY: `at + 8 <= width` and every `n * width + at + 8 <= 4 * width <= xs.len()`.
        unsafe {
            let weights = v128_load(row.as_ptr().add(at).cast());
            for (n, sum) in sums.iter_mut().enumerate() {
                let x = v128_load(xs.as_ptr().add(n * width + at).cast());
                *sum = i32x4_add(*sum, i32x4_dot_i16x8(x, weights));
            }
        }
    }
    totals(sums)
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

/// Returns how likely an RGB `SIDE` × `SIDE` image is to be NSFW, from 0 to 1.
pub fn run(rgb: &[u8]) -> [f32; SCORES] {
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
        let (norm1, qkv, proj) = (norm(&mut weights), weights.linear(WIDTH, 3 * WIDTH), weights.linear(WIDTH, WIDTH));
        let (norm2, fc1, fc2) = (norm(&mut weights), weights.linear(WIDTH, HIDDEN), weights.linear(HIDDEN, WIDTH));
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
    let last = norm(&mut weights);
    let logits = weights.linear(WIDTH, 2).run(&last.run(&x));
    [1.0 / (1.0 + (logits[1] - logits[0]).exp())]
}
