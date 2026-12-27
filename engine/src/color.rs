//! Turns away color information that would show viewers a picture the model does not see.
//!
//! The model reads plain pixel values. That is close enough for every ordinary profile, but
//! an extreme one can turn a faint pattern into a clear picture.

/// How many places of a tone curve to look at.
const STEPS: usize = 64;

/// Accepts tone curves between a gamma of 1 and 3, which includes sRGB and its relatives.
fn is_ordinary_curve(curve: impl Fn(f32) -> Option<f32>) -> bool {
    (1..STEPS).map(|step| step as f32 / STEPS as f32).all(|x| {
        let allowed = x.powi(3) - 0.03..=x + 0.03;
        curve(x).is_some_and(|y| allowed.contains(&y))
    })
}

fn is_ordinary_gamma(gamma: f32) -> bool {
    (1.0..=3.0).contains(&gamma)
}

/// Whether an ICC profile only describes a normal screen or grayscale.
pub fn is_ordinary_profile(icc: &[u8]) -> bool {
    check_profile(icc).unwrap_or(false)
}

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
    let tones =
        is_ordinary_tone(find(b"rTRC")?) && is_ordinary_tone(find(b"gTRC")?) && is_ordinary_tone(find(b"bTRC")?);
    // How much each channel adds to the brightness, so none can be hidden.
    let light = |name: &[u8]| fixed(find(name)?, 12);
    let (red, green, blue) = (light(b"rXYZ")?, light(b"gXYZ")?, light(b"bXYZ")?);
    Some(tones && (0.1..0.4).contains(&red) && (0.5..0.9).contains(&green) && (-0.02..0.2).contains(&blue))
}

/// Reads a `curv` or `para` tag.
fn is_ordinary_tone(tag: &[u8]) -> bool {
    if tag.starts_with(b"curv") {
        return match long(tag, 8) {
            Some(0) => true,
            Some(1) => short(tag, 12).is_some_and(|gamma| is_ordinary_gamma(gamma as f32 / 256.0)),
            Some(length) => is_ordinary_curve(|x| {
                let place = (x * (length - 1) as f32).round() as usize;
                Some(short(tag, 12 + place.checked_mul(2)?)? as f32 / 65535.0)
            }),
            None => false,
        };
    }
    if !tag.starts_with(b"para") {
        return false;
    }
    let value = |n: usize| fixed(tag, 12 + n * 4);
    is_ordinary_curve(|x| {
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
        let white = colors.white.0.into_value();
        colors.red.0.into_value() > 0.5
            && colors.green.1.into_value() > 0.5
            && colors.blue.1.into_value() < 0.2
            && (0.25..0.4).contains(&white)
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
