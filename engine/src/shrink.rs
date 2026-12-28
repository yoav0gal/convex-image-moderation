//! Makes a small upright JPEG without metadata, for models that run somewhere else.

use jpeg_encoder::{ColorType, Encoder};
use std::cell::Cell;

/// Decoding keeps about twice this, so a copy is never enlarged from less than it needs.
pub const SIDE: usize = 512;
const QUALITY: u8 = 85;

thread_local! {
    static COPY: Cell<(*const u8, usize)> = const { Cell::new((core::ptr::null(), 0)) };
}

/// # Safety
/// `ptr` and `len` must come from one call to `alloc`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn shrink(ptr: *mut u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let image = match unsafe { crate::decode(ptr, len) } {
        Ok(image) => image,
        Err(error) => return error as i32,
    };
    let (width, height, pixels) = image.copy();
    let mut jpeg = Vec::new();
    Encoder::new(&mut jpeg, QUALITY)
        .encode(&pixels, width as u16, height as u16, ColorType::Rgb)
        .expect("the size fits a JPEG and a vector takes every byte");
    let jpeg = jpeg.leak();
    COPY.set((jpeg.as_ptr(), jpeg.len()));
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn copy_start() -> *const u8 {
    COPY.get().0
}

#[unsafe(no_mangle)]
pub extern "C" fn copy_length() -> usize {
    COPY.get().1
}
