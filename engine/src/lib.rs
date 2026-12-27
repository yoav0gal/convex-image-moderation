//! Scores an encoded image without leaving the Convex isolate.
//!
//! The host calls `alloc`, copies the file in, calls `score`, and drops the instance.
//! A positive result is an [`image::Error`]; zero means `result` holds the score.

mod color;
mod image;
mod model;
mod simd;

use std::cell::Cell;

thread_local! {
    static RESULT: Cell<f32> = const { Cell::new(0.0) };
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::leak(vec![0; len].into_boxed_slice()).as_mut_ptr()
}

/// # Safety
/// `ptr` and `len` must come from one call to `alloc`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn score(ptr: *mut u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let bytes = unsafe { Box::from_raw(core::ptr::slice_from_raw_parts_mut(ptr, len)) };
    let image = match image::decode(&bytes) {
        Ok(image) => image,
        Err(error) => return error as i32,
    };
    drop(bytes);
    let worst = |image: &image::Rgb| image.views().map(|view| model::nsfw(&view)).fold(0.0, f32::max);
    let on_white = worst(&image);
    RESULT.set(image.on_black().map_or(on_white, |image| on_white.max(worst(&image))));
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn result() -> f32 {
    RESULT.get()
}
