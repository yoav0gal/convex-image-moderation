//! The few vector kernels the model spends its time in.

use core::arch::wasm32::*;

/// Finishes four sums at once by transposing them, so each lane needs one addition.
#[inline(always)]
fn totals([a, b, c, d]: [v128; 4]) -> v128 {
    let ab = i32x4_add(i32x4_shuffle::<0, 4, 1, 5>(a, b), i32x4_shuffle::<2, 6, 3, 7>(a, b));
    let cd = i32x4_add(i32x4_shuffle::<0, 4, 1, 5>(c, d), i32x4_shuffle::<2, 6, 3, 7>(c, d));
    i32x4_add(i64x2_shuffle::<0, 2>(ab, cd), i64x2_shuffle::<1, 3>(ab, cd))
}

/// Dots four rows of `xs`, each `row.len()` apart, with one `row` of values in 0..=127.
/// `row.len()` must be a multiple of sixteen.
#[inline(always)]
pub fn dot4_i7(xs: &[i8], row: &[u8]) -> v128 {
    let width = row.len();
    assert!(width.is_multiple_of(16) && xs.len() >= 4 * width);
    let mut sums = [i32x4_splat(0); 4];
    for at in (0..width).step_by(16) {
        // SAFETY: `at + 16 <= width` and every `n * width + at + 16 <= 4 * width <= xs.len()`.
        unsafe {
            let weights = v128_load(row.as_ptr().add(at).cast());
            for (n, sum) in sums.iter_mut().enumerate() {
                let x = v128_load(xs.as_ptr().add(n * width + at).cast());
                *sum = i32x4_relaxed_dot_i8x16_i7x16_add(x, weights, *sum);
            }
        }
    }
    totals(sums)
}

/// Dots four int16 rows of `xs`, each `row.len()` apart, with one `row`.
/// `row.len()` must be a multiple of eight.
#[inline(always)]
pub fn dot4_i16(xs: &[i16], row: &[i16]) -> v128 {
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

/// Folds `values` four lanes at a time, then the lanes together.
/// `f` must accept its own output, and `start` must not change a result.
#[inline(always)]
pub fn fold(values: &[f32], start: f32, f: impl Fn(v128, v128) -> v128) -> f32 {
    let (chunks, rest) = values.as_chunks::<4>();
    let mut last = [start; 4];
    last[..rest.len()].copy_from_slice(rest);
    let mut lanes = f(f32x4_splat(start), load(&last));
    for chunk in chunks {
        lanes = f(lanes, load(chunk));
    }
    let pairs = f(lanes, i64x2_shuffle::<1, 0>(lanes, lanes));
    f32x4_extract_lane::<0>(f(pairs, i32x4_shuffle::<1, 0, 3, 2>(pairs, pairs)))
}

#[inline(always)]
pub fn load(values: &[f32; 4]) -> v128 {
    f32x4(values[0], values[1], values[2], values[3])
}

#[inline(always)]
pub fn store(values: &mut [f32; 4], v: v128) {
    // SAFETY: the array is exactly sixteen writable bytes.
    unsafe { v128_store(values.as_mut_ptr().cast(), v) }
}

/// Writes `values * scale`, rounded to integers, to the start of `out`.
#[inline(always)]
pub fn round<T: Copy>(values: &[f32], scale: f32, out: &mut [T], cast: impl Fn(i32) -> T) {
    let scale = f32x4_splat(scale);
    let quantize = |chunk: &[f32; 4]| {
        let lanes = i32x4_trunc_sat_f32x4(f32x4_nearest(f32x4_mul(load(chunk), scale)));
        [
            cast(i32x4_extract_lane::<0>(lanes)),
            cast(i32x4_extract_lane::<1>(lanes)),
            cast(i32x4_extract_lane::<2>(lanes)),
            cast(i32x4_extract_lane::<3>(lanes)),
        ]
    };
    let (chunks, rest) = values.as_chunks::<4>();
    for (chunk, out) in chunks.iter().zip(out.as_chunks_mut::<4>().0) {
        *out = quantize(chunk);
    }
    let mut last = [0.0; 4];
    last[..rest.len()].copy_from_slice(rest);
    out[chunks.len() * 4..][..rest.len()].copy_from_slice(&quantize(&last)[..rest.len()]);
}

/// Runs `f` over `values` four lanes at a time.
#[inline(always)]
pub fn map(values: &mut [f32], f: impl Fn(v128) -> v128) {
    let (chunks, rest) = values.as_chunks_mut::<4>();
    for chunk in chunks {
        store(chunk, f(load(chunk)));
    }
    let mut last = [0.0; 4];
    last[..rest.len()].copy_from_slice(rest);
    let done = f(load(&last));
    store(&mut last, done);
    rest.copy_from_slice(&last[..rest.len()]);
}

/// `exp(x)`, accurate to a few ulp, clamped to the range f32 can hold.
#[inline(always)]
pub fn exp(x: v128) -> v128 {
    let s = f32x4_splat;
    let x = f32x4_max(f32x4_min(x, s(88.0)), s(-87.0));
    let n = f32x4_nearest(f32x4_mul(x, s(core::f32::consts::LOG2_E)));
    let r = f32x4_sub(x, f32x4_mul(n, s(0.693_359_4)));
    let r = f32x4_sub(r, f32x4_mul(n, s(-2.121_944_4e-4)));
    let mut y = s(1.987_569_1e-4);
    for c in [1.398_199_9e-3, 8.333_452e-3, 4.166_579_6e-2, 1.666_666_5e-1, 0.5, 1.0, 1.0] {
        y = f32x4_add(f32x4_mul(y, r), s(c));
    }
    let exponent = i32x4_shl(i32x4_add(i32x4_trunc_sat_f32x4(n), i32x4_splat(127)), 23);
    f32x4_mul(y, exponent)
}

/// Exact GELU, `x * Φ(x)`, with erf from Abramowitz and Stegun 7.1.26.
#[inline(always)]
pub fn gelu(x: v128) -> v128 {
    let s = f32x4_splat;
    let z = f32x4_mul(f32x4_abs(x), s(core::f32::consts::FRAC_1_SQRT_2));
    let t = f32x4_div(s(1.0), f32x4_add(s(1.0), f32x4_mul(s(0.327_591_1), z)));
    let mut tail = s(1.061_405_4);
    for c in [-1.453_152, 1.421_413_8, -0.284_496_74, 0.254_829_6, 0.0] {
        tail = f32x4_add(f32x4_mul(tail, t), s(c));
    }
    let tail = f32x4_mul(tail, exp(f32x4_neg(f32x4_mul(z, z))));
    // Φ(x) is `tail / 2` below zero and `1 - tail / 2` above it.
    let half = f32x4_mul(tail, s(0.5));
    f32x4_mul(x, v128_bitselect(half, f32x4_sub(s(1.0), half), f32x4_lt(x, s(0.0))))
}
