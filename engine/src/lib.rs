//! Looks at an encoded image without leaving the Convex isolate.
//!
//! The host calls `alloc`, copies the file in, calls `score` or `shrink`, and drops the
//! instance. A positive result is an [`image::Error`], and zero means there is an answer.

mod color;
mod image;

#[cfg(not(feature = "shrink"))]
mod nn;
#[cfg(not(feature = "shrink"))]
mod score;
#[cfg(not(feature = "shrink"))]
mod simd;

#[cfg_attr(feature = "shrink", path = "shrink.rs")]
#[cfg_attr(feature = "quick", path = "swiftformer.rs")]
#[cfg_attr(not(any(feature = "quick", feature = "shrink")), path = "vit.rs")]
mod model;

#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::leak(vec![0; len].into_boxed_slice()).as_mut_ptr()
}

/// # Safety
/// `ptr` and `len` must come from one call to `alloc`.
unsafe fn decode(ptr: *mut u8, len: usize) -> Result<image::Rgb, image::Error> {
    // SAFETY: guaranteed by the caller.
    let bytes = unsafe { Box::from_raw(core::ptr::slice_from_raw_parts_mut(ptr, len)) };
    image::decode(&bytes)
}
