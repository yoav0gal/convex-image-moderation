//! Runs the model over every view of an image and keeps the highest scores.

use crate::image::Rgb;
use crate::model::{SCORES, run};
use std::cell::Cell;

thread_local! {
    static RESULT: Cell<[f32; SCORES]> = const { Cell::new([0.0; SCORES]) };
}

/// # Safety
/// `ptr` and `len` must come from one call to `alloc`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn score(ptr: *mut u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let image = match unsafe { crate::decode(ptr, len) } {
        Ok(image) => image,
        Err(error) => return error as i32,
    };
    let mut worst = [0.0f32; SCORES];
    let mut look = |image: &Rgb| {
        for view in image.views() {
            worst.iter_mut().zip(run(&view)).for_each(|(worst, score)| *worst = worst.max(score));
        }
    };
    look(&image);
    // A picture can hide on a white page or on a black one, so both are scored.
    if image.is_transparent() {
        look(&image.on(0));
    }
    RESULT.set(worst);
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn result(n: usize) -> f32 {
    RESULT.get()[n]
}
