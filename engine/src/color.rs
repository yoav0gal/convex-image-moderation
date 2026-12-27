//! Turns away color information that would show viewers a picture the model does not see.
//!
//! The model reads plain pixel values. That is close enough for every ordinary profile, but
//! an extreme one can turn a faint pattern into a clear picture.

/// Accepts a tone curve that rises without jumps and stays near a gamma of 1 to 3, as sRGB
/// and its relatives do. `at` gives the curve at `n / last` for every `n` up to `last`.
fn is_ordinary_curve(last: usize, at: impl Fn(usize) -> Option<f32>) -> bool {
    let middle = last.div_ceil(2);
    let Some(light) = at(middle).filter(|_| last > 1) else { return false };
    let gamma = light.ln() / (middle as f32 / last as f32).ln();
    let mut previous = 0.0;
    is_ordinary_gamma(gamma)
        && (0..=last).all(|n| {
            // Compared the way eyes do, or dark tones could hide too much.
            let seen = |light: f32| light.max(0.0).powf(1.0 / 2.2);
            let expected = seen((n as f32 / last as f32).powf(gamma));
            at(n).is_some_and(|light| {
                let rise = light - previous;
                previous = light;
                (0.0..=4.0 / last as f32).contains(&rise) && (seen(light) - expected).abs() < 0.07
            })
        })
}

fn is_ordinary_gamma(gamma: f32) -> bool {
    (0.98..=3.0).contains(&gamma)
}

/// Whether an ICC profile only describes a normal screen or grayscale.
pub fn is_ordinary_profile(icc: &[u8]) -> bool {
    check_profile(icc).unwrap_or(false)
}

type Range = (f32, f32);

fn check_profile(icc: &[u8]) -> Option<bool> {
    let count = long(icc, 128)? as usize;
    let tags = icc.get(132..)?.chunks_exact(12).take(count);
    let find = |name: &[u8]| {
        let tag = tags.clone().find(|tag| tag.starts_with(name))?;
        let (start, length) = (long(tag, 4)? as usize, long(tag, 8)? as usize);
        icc.get(start..start.checked_add(length)?)
    };
    // Lookup tables take over from the curves and can do anything.
    if tags.clone().any(|tag| tag.starts_with(b"A2B") || tag.starts_with(b"D2B")) {
        return Some(false);
    }
    if icc.get(16..20)? == b"GRAY" {
        return Some(is_ordinary_tone(find(b"kTRC")?));
    }
    if icc.get(16..20)? != b"RGB " {
        return Some(false);
    }
    // Where red, green and blue may sit, so that no channel is hidden or blown up.
    let channels: [(&[u8], &[u8], [Range; 3]); 3] = [
        (b"rTRC", b"rXYZ", [(0.2, 0.85), (0.1, 0.4), (-0.05, 0.15)]),
        (b"gTRC", b"gXYZ", [(0.05, 0.6), (0.5, 0.9), (-0.05, 0.3)]),
        (b"bTRC", b"bXYZ", [(-0.02, 0.3), (-0.02, 0.2), (0.6, 0.95)]),
    ];
    for (tone, place, limits) in channels {
        let place = find(place)?;
        for (n, (low, high)) in limits.into_iter().enumerate() {
            if !(low..=high).contains(&fixed(place, 8 + n * 4)?) {
                return Some(false);
            }
        }
        if !is_ordinary_tone(find(tone)?) {
            return Some(false);
        }
    }
    Some(true)
}

/// Reads a `curv` or `para` tag.
fn is_ordinary_tone(tag: &[u8]) -> bool {
    if tag.starts_with(b"curv") {
        return match long(tag, 8) {
            Some(0) => true,
            Some(1) => short(tag, 12).is_some_and(|gamma| is_ordinary_gamma(gamma as f32 / 256.0)),
            Some(2) => (short(tag, 12), short(tag, 14)) == (Some(0), Some(65535)),
            Some(length) => {
                let entry = |n: usize| Some(short(tag, n.checked_mul(2)?.checked_add(12)?)? as f32 / 65535.0);
                is_ordinary_curve(length as usize - 1, entry)
            }
            None => false,
        };
    }
    if !tag.starts_with(b"para") {
        return false;
    }
    let value = |n: usize| fixed(tag, 12 + n * 4);
    is_ordinary_curve(255, |n| {
        let x = n as f32 / 255.0;
        let power = |a: f32, b: f32| Some((a * x + b).max(0.0).powf(value(0)?));
        match short(tag, 8)? {
            0 => power(1.0, 0.0),
            kind @ (1 | 2) => {
                let (a, b) = (value(1)?, value(2)?);
                let lift = if kind == 2 { value(3)? } else { 0.0 };
                Some(if a * x + b >= 0.0 { power(a, b)? } else { 0.0 } + lift)
            }
            kind @ (3 | 4) => {
                let (lift, line) = if kind == 4 { (value(5)?, value(6)?) } else { (0.0, 0.0) };
                Some(if x >= value(4)? { power(value(1)?, value(2)?)? + lift } else { value(3)? * x + line })
            }
            _ => None,
        }
    })
}

/// Whether the color chunks of a PNG, other than its ICC profile, describe a normal screen.
pub fn is_ordinary_png(info: &png::Info) -> bool {
    let gamma = info.gama_chunk.is_none_or(|gamma| is_ordinary_gamma(1.0 / gamma.into_value()));
    let colors = info.chrm_chunk.is_none_or(|colors| {
        let inside = |(x, y): (png::ScaledFloat, png::ScaledFloat), (left, right), (low, high)| {
            (left..=right).contains(&x.into_value()) && (low..=high).contains(&y.into_value())
        };
        inside(colors.white, (0.25, 0.4), (0.25, 0.42))
            && inside(colors.red, (0.55, 0.8), (0.2, 0.4))
            && inside(colors.green, (0.1, 0.4), (0.5, 0.9))
            && inside(colors.blue, (0.0, 0.2), (0.0, 0.2))
    });
    // The rest are for HDR, and dim the same values a lot.
    let transfer = info
        .coding_independent_code_points
        .is_none_or(|points| matches!(points.transfer_function, 1 | 4..=6 | 8 | 11 | 13..=15));
    gamma && colors && transfer
}

fn short(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(bytes.get(at..at.checked_add(2)?)?.try_into().ok()?))
}

fn long(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(bytes.get(at..at.checked_add(4)?)?.try_into().ok()?))
}

fn fixed(bytes: &[u8], at: usize) -> Option<f32> {
    Some(long(bytes, at)? as i32 as f32 / 65536.0)
}
