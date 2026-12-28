//! OwenElliott/image-safety-classifier-s, a SwiftFormer-S at 224 px.
//!
//! Values are kept as rows of channels, one row per pixel, so that every 1 × 1
//! convolution is a `Linear`. Norms and layer scales are part of the exported weights.

use crate::nn::{Aligned, Quantized, Reader, add};
use crate::simd::{gelu, load, map, store};
use core::arch::wasm32::*;

pub const SIDE: usize = 224;
/// Explicit, then gore.
pub const SCORES: usize = 2;
const STEM: usize = 24;
/// Channels and blocks of each stage.
const STAGES: [(usize, usize); 4] = [(48, 3), (64, 3), (168, 9), (224, 6)];
/// What the model's mean color is after subtracting 128. Padding has this color.
const EDGE: [i8; 3] = [-4, -12, -24];

static WEIGHTS: &Aligned<[u8]> = &Aligned(*include_bytes!("../quick.bin"));

/// Calls `f` with every output of a 3 × 3 convolution that halves the size, and with
/// where its nine inputs are. Those outside the image are nothing.
fn halve(side: usize, mut f: impl FnMut(usize, usize, Option<usize>)) {
    for out in 0..(side / 2) * (side / 2) {
        let (y, x) = (out / (side / 2) * 2, out % (side / 2) * 2);
        for tap in 0..9 {
            // One less than the pixel, because the padding is one.
            let (y, x) = (y + tap / 3, x + tap % 3);
            let inside = (1..=side).contains(&y) && (1..=side).contains(&x);
            f(out, tap, inside.then(|| (y - 1) * side + x - 1));
        }
    }
}

fn downsample(weights: &mut Reader, x: &[f32], side: usize, inputs: usize, outputs: usize) -> Vec<f32> {
    let mut patches = vec![0.0; (side / 2) * (side / 2) * 9 * inputs];
    halve(side, |out, tap, pixel| {
        if let Some(pixel) = pixel {
            patches[(out * 9 + tap) * inputs..][..inputs].copy_from_slice(&x[pixel * inputs..][..inputs]);
        }
    });
    weights.linear(9 * inputs, outputs).run(&patches)
}

/// A 3 × 3 convolution of each channel with itself.
fn depthwise(weights: &mut Reader, x: &[f32], side: usize, width: usize) -> Vec<f32> {
    let (taps, bias) = (weights.floats(9 * width), weights.floats(width));
    let mut out = Vec::with_capacity(x.len());
    for at in 0..side * side {
        let start = out.len();
        out.extend_from_slice(bias);
        let out = &mut out[start..];
        for (tap, taps) in taps.chunks_exact(width).enumerate() {
            let (y, x_) = (at / side + tap / 3, at % side + tap % 3);
            if (1..=side).contains(&y) && (1..=side).contains(&x_) {
                let pixel = &x[((y - 1) * side + x_ - 1) * width..][..width];
                let lanes = out.as_chunks_mut::<4>().0.iter_mut();
                for ((out, tap), pixel) in lanes.zip(taps.as_chunks::<4>().0).zip(pixel.as_chunks::<4>().0) {
                    store(out, f32x4_add(load(out), f32x4_mul(load(tap), load(pixel))));
                }
            }
        }
    }
    out
}

/// Adds two layers with a GELU between them to what came before.
fn expand(weights: &mut Reader, skip: &mut [f32], x: &[f32], width: usize, hidden: usize) {
    let mut wide = weights.linear(width, hidden).run(x);
    map(&mut wide, gelu);
    add(skip, &weights.linear(hidden, width).run(&wide));
}

/// Scales every row to a length of one.
fn normalize(x: &mut [f32], width: usize) {
    for row in x.chunks_exact_mut(width) {
        let length = row.iter().map(|v| v * v).sum::<f32>().sqrt().max(1e-12);
        row.iter_mut().for_each(|v| *v /= length);
    }
}

/// Attention with one query for the whole image, which is why this model is quick.
fn attend(weights: &mut Reader, x: &mut [f32], width: usize) {
    let mut query = weights.linear(width, width).run(x);
    let mut key = weights.linear(width, width).run(x);
    normalize(&mut query, width);
    normalize(&mut key, width);
    let guide = weights.floats(width);
    let mut attention: Vec<f32> =
        query.chunks_exact(width).map(|row| row.iter().zip(guide).map(|(q, g)| q * g).sum()).collect();
    let tokens = attention.len();
    normalize(&mut attention, tokens);
    let mut global = vec![0.0; width];
    for (row, share) in query.chunks_exact(width).zip(&attention) {
        global.iter_mut().zip(row).for_each(|(sum, q)| *sum += q * share);
    }
    for row in key.chunks_exact_mut(width) {
        row.iter_mut().zip(&global).for_each(|(k, g)| *k *= g);
    }
    let mut mixed = weights.linear(width, width).run(&key);
    add(&mut mixed, &query);
    add(x, &weights.linear(width, width).run(&mixed));
}

/// Returns how likely an RGB `SIDE` × `SIDE` image is to be explicit and to show gore.
pub fn run(rgb: &[u8]) -> [f32; SCORES] {
    assert_eq!(rgb.len(), SIDE * SIDE * 3);
    let weights = &mut Reader(&WEIGHTS.0);

    let mut side = SIDE / 2;
    let mut pixels = Quantized::zeros(side * side, 9 * 3);
    let width = pixels.width;
    halve(SIDE, |out, tap, pixel| {
        let color = pixel.map_or(EDGE, |at| [0, 1, 2].map(|c| (rgb[at * 3 + c] as i16 - 128) as i8));
        pixels.data[out * width + tap * 3..][..3].copy_from_slice(&color);
    });
    pixels.steps.fill(1.0);
    let mut x = weights.linear(9 * 3, STEM).run_quantized(&pixels.finish());
    let mut inputs = STEM;

    for (stage, (width, blocks)) in STAGES.into_iter().enumerate() {
        let relu = |x: &mut [f32]| x.iter_mut().for_each(|v| *v = v.max(0.0));
        if stage == 0 {
            relu(&mut x);
        }
        x = downsample(weights, &x, side, inputs, width);
        if stage == 0 {
            relu(&mut x);
        }
        (side, inputs) = (side / 2, width);
        for block in 0..blocks {
            let last = block == blocks - 1;
            let near = depthwise(weights, &x, side, width);
            expand(weights, &mut x, &near, width, if last { width } else { 4 * width });
            if last {
                attend(weights, &mut x, width);
                let before = x.clone();
                expand(weights, &mut x, &before, width, 4 * width);
            }
        }
    }

    let mut mean = vec![0.0; inputs];
    x.chunks_exact(inputs).for_each(|row| add(&mut mean, row));
    mean.iter_mut().for_each(|v| *v /= (side * side) as f32);
    // In the model's order: gore, explicit, neither.
    let logits = weights.linear(inputs, 3).run(&mean);
    let odds: Vec<f32> = logits.iter().map(|v| (v - logits[2]).exp()).collect();
    let total: f32 = odds.iter().sum();
    [odds[1] / total, odds[0] / total]
}
