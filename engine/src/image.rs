//! Decodes untrusted JPEG, PNG and WebP bytes into what the models read.

use crate::color::{is_ordinary_png, is_ordinary_profile};
use crate::model::SIDE;
use std::io::Cursor;

/// Why an image was not scored. The numbers are the wire format `engine.ts` reads.
#[derive(Clone, Copy, Debug)]
pub enum Error {
    Unsupported = 1,
    Corrupt = 2,
    TooLarge = 3,
    Animated = 4,
}

impl From<jpeg_decoder::Error> for Error {
    fn from(error: jpeg_decoder::Error) -> Self {
        if matches!(error, jpeg_decoder::Error::Unsupported(_)) { Self::Unsupported } else { Self::Corrupt }
    }
}

impl From<png::DecodingError> for Error {
    fn from(error: png::DecodingError) -> Self {
        if matches!(error, png::DecodingError::LimitsExceeded) { Self::TooLarge } else { Self::Corrupt }
    }
}

impl From<image_webp::DecodingError> for Error {
    fn from(error: image_webp::DecodingError) -> Self {
        if matches!(error, image_webp::DecodingError::MemoryLimitExceeded) { Self::TooLarge } else { Self::Corrupt }
    }
}

/// JPEG and PNG shrink while they decode, so they can start large.
const MAX_PIXELS: usize = 50_000_000;
/// The rest hold every pixel at once.
const MAX_BUFFERED_PIXELS: usize = 8_000_000;
/// What a decoded image may still hold after shrinking.
const MAX_KEPT_PIXELS: usize = 4_000_000;
/// The longest shape one view may cover. Longer images are split into more views.
const MAX_ASPECT: f32 = 1.8;
const MAX_VIEWS: usize = 4;

pub struct Rgb {
    width: usize,
    height: usize,
    data: Vec<u8>,
    /// How much of the white behind each pixel shows, or nothing if none does.
    behind: Vec<u8>,
    /// Every way that viewers may turn it.
    turns: Vec<Turn>,
}

pub fn decode(bytes: &[u8]) -> Result<Rgb, Error> {
    match bytes {
        [0xff, 0xd8, 0xff, ..] => jpeg(bytes),
        [0x89, b'P', b'N', b'G', ..] => png(bytes),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => webp(bytes),
        _ => Err(Error::Unsupported),
    }
}

/// Rejects sizes that would not fit in memory and shapes the views could not cover fairly.
fn guard(width: usize, height: usize, limit: usize) -> Result<(), Error> {
    let (short, long) = (width.min(height), width.max(height));
    if short == 0 {
        Err(Error::Corrupt)
    } else if width.saturating_mul(height) > limit {
        Err(Error::TooLarge)
    } else if long as f32 > short as f32 * MAX_ASPECT * MAX_VIEWS as f32 {
        Err(Error::Unsupported)
    } else {
        Ok(())
    }
}

fn jpeg(bytes: &[u8]) -> Result<Rgb, Error> {
    use jpeg_decoder::{CodingProcess, Decoder, PixelFormat};
    let mut decoder = Decoder::new(Cursor::new(bytes));
    decoder.read_info()?;
    let info = decoder.info().ok_or(Error::Corrupt)?;
    // The decoder does not shrink these, and gives the wrong size for them.
    if info.coding_process == CodingProcess::Lossless {
        return Err(Error::Unsupported);
    }
    // A progressive file buffers every coefficient, whatever size we ask for.
    let limit = if info.coding_process == CodingProcess::DctProgressive { MAX_BUFFERED_PIXELS } else { MAX_PIXELS };
    guard(info.width.into(), info.height.into(), limit)?;
    // Twice the model's size leaves detail for the final resize, unless the shape makes that too big.
    let mut scale = |side: usize| {
        let (width, height) = decoder.scale(side as u16, side as u16)?;
        Ok::<_, Error>((width as usize, height as usize))
    };
    let (mut width, mut height) = scale(SIDE * 2)?;
    if width * height > MAX_KEPT_PIXELS {
        (width, height) = scale(SIDE)?;
    }
    if width * height > 2 * MAX_KEPT_PIXELS {
        return Err(Error::TooLarge);
    }
    let pixels = decoder.decode()?;
    // Metadata may come right up to the pixels, so it is only complete now.
    if decoder.icc_profile().is_some_and(|icc| !is_ordinary_profile(&icc)) {
        return Err(Error::Unsupported);
    }
    let turn = |exif: Option<&[u8]>| exif.map_or(Turn::default(), Turn::from_exif);
    // Given two rotations, browsers follow the first and the decoder keeps the last.
    let last = decoder.exif_data();
    let first = last.and_then(|_| bytes.windows(6).position(|w| w == b"Exif\0\0")).map(|at| &bytes[at..]);
    if turn(first) != turn(last) {
        return Err(Error::Unsupported);
    }
    let turns = vec![turn(last)];
    let data = match info.pixel_format {
        PixelFormat::RGB24 => pixels,
        PixelFormat::L8 => pixels.iter().flat_map(|&v| [v; 3]).collect(),
        PixelFormat::L16 => pixels.chunks_exact(2).flat_map(|v| [v[1]; 3]).collect(),
        PixelFormat::CMYK32 => pixels
            .chunks_exact(4)
            .flat_map(|p| [0, 1, 2].map(|c| ((255 - p[c] as u16) * (255 - p[3] as u16) / 255) as u8))
            .collect(),
    };
    if data.len() != width * height * 3 {
        return Err(Error::Corrupt);
    }
    Ok(Rgb { width, height, data, behind: Vec::new(), turns })
}

fn png(bytes: &[u8]) -> Result<Rgb, Error> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info()?;
    let info = reader.info();
    // Even one frame is too many: viewers show it instead of the image decoded here.
    if info.animation_control.is_some() {
        return Err(Error::Animated);
    }
    if !is_ordinary_png(info) || info.icc_profile.as_deref().is_some_and(|icc| !is_ordinary_profile(icc)) {
        return Err(Error::Unsupported);
    }
    let (width, height, interlaced) = (info.width as usize, info.height as usize, info.interlaced);
    guard(width, height, if interlaced { MAX_BUFFERED_PIXELS } else { MAX_PIXELS })?;
    let channels = reader.output_color_type().0.samples();
    let mut shrink = Shrink::new(width, height, channels);
    if interlaced {
        let mut pixels = vec![0; reader.output_buffer_size().ok_or(Error::TooLarge)?];
        reader.next_frame(&mut pixels)?;
        pixels.chunks_exact(width * channels).for_each(|row| shrink.push(row));
    } else {
        while let Some(row) = reader.next_row()? {
            shrink.push(row.data());
        }
    }
    // The rotation may come after the pixels, and a file cut off there still shows.
    let _ = reader.finish();
    let turn = reader.info().exif_metadata.as_deref().map_or(Turn::default(), Turn::from_exif);
    shrink.finish(vec![turn])
}

fn webp(bytes: &[u8]) -> Result<Rgb, Error> {
    let mut decoder = image_webp::WebPDecoder::new(Cursor::new(bytes))?;
    if decoder.is_animated() {
        return Err(Error::Animated);
    }
    let (width, height) = decoder.dimensions();
    let (width, height) = (width as usize, height as usize);
    guard(width, height, MAX_BUFFERED_PIXELS)?;
    if decoder.icc_profile()?.is_some_and(|icc| !is_ordinary_profile(&icc)) {
        return Err(Error::Unsupported);
    }
    let turn = decoder.exif_metadata().ok().flatten().map_or(Turn::default(), |exif| Turn::from_exif(&exif));
    // Chrome ignores the rotation of a WebP and Safari follows it.
    let turns = if turn == Turn::default() { vec![turn] } else { vec![turn, Turn::default()] };
    // Some viewers apply transparency that the header does not mention.
    if !decoder.has_alpha() && has_webp_chunk(bytes, b"ALPH") {
        return Err(Error::Unsupported);
    }
    let channels = if decoder.has_alpha() { 4 } else { 3 };
    let mut pixels = vec![0; decoder.output_buffer_size().ok_or(Error::TooLarge)?];
    decoder.read_image(&mut pixels)?;
    let mut shrink = Shrink::new(width, height, channels);
    pixels.chunks_exact(width * channels).for_each(|row| shrink.push(row));
    shrink.finish(turns)
}

fn has_webp_chunk(bytes: &[u8], name: &[u8]) -> bool {
    let mut rest = &bytes[12..];
    while let Some((&[a, b, c, d], body)) = rest.get(4..).and_then(|rest| rest.split_first_chunk()) {
        if rest.starts_with(name) {
            return true;
        }
        let length = u32::from_le_bytes([a, b, c, d]) as usize;
        rest = length.checked_next_multiple_of(2).and_then(|length| body.get(length..)).unwrap_or_default();
    }
    false
}

/// How viewers turn the stored pixels before showing them.
#[derive(Clone, Copy, Default, PartialEq)]
struct Turn {
    transpose: bool,
    flip_x: bool,
    flip_y: bool,
}

impl Turn {
    /// Reads the orientation tag of a TIFF block, ignoring anything malformed.
    fn from_exif(exif: &[u8]) -> Self {
        Self::parse(exif).unwrap_or_default()
    }

    fn parse(exif: &[u8]) -> Option<Self> {
        // Some WebP files repeat the marker that JPEG puts in front.
        let exif = exif.strip_prefix(b"Exif\0\0").unwrap_or(exif);
        let little = exif.starts_with(b"II");
        let short = |at: usize| -> Option<usize> {
            let bytes = exif.get(at..at.checked_add(2)?)?.try_into().ok()?;
            Some(if little { u16::from_le_bytes(bytes) } else { u16::from_be_bytes(bytes) }.into())
        };
        let long = |at: usize| {
            Some(if little { short(at)? | short(at + 2)? << 16 } else { short(at)? << 16 | short(at + 2)? })
        };
        let directory = long(4)?;
        let entry = (0..short(directory)?).map(|n| directory + 2 + n * 12).find(|&at| short(at) == Some(0x0112))?;
        let (transpose, flip_x, flip_y) = match short(entry + 8)? {
            2 => (false, true, false),
            3 => (false, true, true),
            4 => (false, false, true),
            5 => (true, false, false),
            6 => (true, true, false),
            7 => (true, true, true),
            8 => (true, false, true),
            _ => return None,
        };
        Some(Self { transpose, flip_x, flip_y })
    }

    /// Turns stored pixels of this size into upright ones.
    fn apply(self, pixels: &[u8], width: usize, height: usize) -> Vec<u8> {
        let Self { transpose, flip_x, flip_y } = self;
        let (columns, rows) = if transpose { (height, width) } else { (width, height) };
        let mut out = Vec::with_capacity(pixels.len());
        for y in 0..rows {
            for x in 0..columns {
                let x = if flip_x { columns - 1 - x } else { x };
                let y = if flip_y { rows - 1 - y } else { y };
                let (x, y) = if transpose { (y, x) } else { (x, y) };
                out.extend_from_slice(&pixels[(y * width + x) * 3..][..3]);
            }
        }
        out
    }
}

/// Averages whole blocks of pixels as rows arrive, and flattens alpha onto white.
struct Shrink {
    factor: usize,
    width: usize,
    height: usize,
    channels: usize,
    rows: usize,
    /// Red, green, blue, and the white that shows through.
    sums: Vec<[u32; 4]>,
    data: Vec<u8>,
    behind: Vec<u8>,
}

impl Shrink {
    fn new(width: usize, height: usize, channels: usize) -> Self {
        // Twice the model's size leaves detail for the final resize, unless the shape makes that too big.
        let detail = width.min(height) / (SIDE * 2);
        let budget = ((width * height) as f32 / MAX_KEPT_PIXELS as f32).sqrt().ceil() as usize;
        let factor = detail.max(budget).max(1);
        let (width, height) = (width / factor, height / factor);
        Shrink {
            factor,
            width,
            height,
            channels,
            rows: 0,
            sums: vec![[0; 4]; width],
            data: Vec::with_capacity(width * height * 3),
            behind: Vec::new(),
        }
    }

    fn push(&mut self, row: &[u8]) {
        if self.data.len() == self.width * self.height * 3 {
            return;
        }
        let blocks = row.chunks_exact(self.factor * self.channels);
        for (sum, block) in self.sums.iter_mut().zip(blocks) {
            for pixel in block.chunks_exact(self.channels) {
                let (rgb, alpha) = match *pixel {
                    [l] => ([l; 3], 255),
                    [l, a] => ([l; 3], a),
                    [r, g, b] => ([r, g, b], 255),
                    [r, g, b, a] => ([r, g, b], a),
                    _ => unreachable!("decoders emit one to four channels"),
                };
                let through = 255 - alpha as u32;
                for (sum, value) in sum.iter_mut().zip(rgb) {
                    *sum += value as u32 * alpha as u32 / 255 + through;
                }
                sum[3] += through;
            }
        }
        self.rows += 1;
        if self.rows == self.factor {
            let area = (self.factor * self.factor) as u32;
            let average = |sum: u32| ((sum + area / 2) / area) as u8;
            let done = self.data.len() / 3;
            for (n, &[r, g, b, through]) in self.sums.iter().enumerate() {
                self.data.extend([r, g, b].map(average));
                if through > 0 {
                    self.behind.resize(self.width * self.height, 0);
                    self.behind[done + n] = average(through);
                }
            }
            self.sums.fill([0; 4]);
            self.rows = 0;
        }
    }

    fn finish(self, turns: Vec<Turn>) -> Result<Rgb, Error> {
        if self.data.len() != self.width * self.height * 3 {
            return Err(Error::Corrupt);
        }
        Ok(Rgb { width: self.width, height: self.height, data: self.data, behind: self.behind, turns })
    }
}

/// Weights of the source pixels behind each of `count` outputs, for an antialiased bicubic.
fn filter(start: f32, length: f32, limit: usize, count: usize) -> Vec<(usize, Vec<f32>)> {
    let scale = length / count as f32;
    let stretch = scale.max(1.0);
    let cubic = |x: f32| match x.abs() {
        x if x < 1.0 => (1.5 * x - 2.5) * x * x + 1.0,
        x if x < 2.0 => ((-0.5 * x + 2.5) * x - 4.0) * x + 2.0,
        _ => 0.0,
    };
    (0..count)
        .map(|i| {
            let center = start + (i as f32 + 0.5) * scale;
            let first = (center - 2.0 * stretch).floor().max(0.0) as usize;
            let last = ((center + 2.0 * stretch).ceil() as usize).min(limit);
            let mut weights: Vec<f32> = (first..last).map(|p| cubic((p as f32 + 0.5 - center) / stretch)).collect();
            let total: f32 = weights.iter().sum();
            weights.iter_mut().for_each(|w| *w /= total);
            (first, weights)
        })
        .collect()
}

#[cfg(not(feature = "shrink"))]
/// Spreads the tones of a faded or dark square over the full range. The model misses
/// nudity in those that people still see. Returns nothing for an ordinary square.
fn restore_contrast(square: &[u8]) -> Option<Vec<u8>> {
    let mut tones: Vec<u8> = square
        .chunks_exact(3)
        .map(|p| ((p[0] as u32 * 77 + p[1] as u32 * 150 + p[2] as u32 * 29) >> 8) as u8)
        .collect();
    tones.sort_unstable();
    let (dark, light) = (tones[tones.len() / 100], tones[tones.len() * 99 / 100]);
    let range = light - dark;
    // At least 16, or the noise in a flat color would become a picture of its own.
    let spread = |value: &u8| (value.saturating_sub(dark) as u32 * 255 / range.max(16) as u32).min(255) as u8;
    (1..128).contains(&range).then(|| square.iter().map(spread).collect())
}

impl Rgb {
    pub fn is_transparent(&self) -> bool {
        !self.behind.is_empty()
    }

    /// The same image on a page of this gray instead of white.
    pub fn on(mut self, gray: u8) -> Self {
        for (pixel, &behind) in self.data.chunks_exact_mut(3).zip(&self.behind) {
            let darker = (behind as u32 * (255 - gray as u32) / 255) as u8;
            pixel.iter_mut().for_each(|value| *value = value.saturating_sub(darker));
        }
        self
    }

    /// Squares that together cover the whole image, so nothing hides outside a center crop.
    /// Faded and dark ones come twice, the second time with their contrast restored.
    #[cfg(not(feature = "shrink"))]
    pub fn views(&self) -> impl Iterator<Item = Vec<u8>> {
        let (width, height) = (self.width as f32, self.height as f32);
        let aspect = width.max(height) / width.min(height);
        let count = ((aspect / MAX_ASPECT).ceil() as usize).clamp(1, MAX_VIEWS);
        (0..count).flat_map(move |i| {
            let part = |length: f32| (length * i as f32 / count as f32, length / count as f32);
            let square = if width > height {
                self.resize(part(width), (0.0, height), SIDE, SIDE)
            } else {
                self.resize((0.0, width), part(height), SIDE, SIDE)
            };
            let restored = restore_contrast(&square);
            let squares = [Some(square), restored].into_iter().flatten();
            squares.flat_map(|square| self.turns.iter().map(move |turn| turn.apply(&square, SIDE, SIDE)))
        })
    }

    /// The whole image, upright, in a size that decision models take: 280 to 1568 on each
    /// side. A very long one is squashed to fit. A transparent one comes twice, on white and
    /// on black, because a drawing can hide on any single color.
    #[cfg(feature = "shrink")]
    pub fn copy(self) -> (usize, usize, Vec<u8>) {
        if !self.is_transparent() {
            return self.fit(1536.0);
        }
        // They go below each other, or side by side when the picture is tall.
        let (width, height, on_white) = self.fit(768.0);
        let (_, _, on_black) = self.on(0).fit(768.0);
        if width >= height {
            return (width, height * 2, [on_white, on_black].concat());
        }
        let rows = on_white.chunks_exact(width * 3).zip(on_black.chunks_exact(width * 3));
        (width * 2, height, rows.flat_map(|(white, black)| [white, black].concat()).collect())
    }

    /// `room` is how long the shorter side may get.
    #[cfg(feature = "shrink")]
    fn fit(&self, room: f32) -> (usize, usize, Vec<u8>) {
        const SHORTEST: f32 = 288.0;
        const LONGEST: f32 = 1536.0;
        let (width, height) = (self.width as f32, self.height as f32);
        let (short, long) = (width.min(height), width.max(height));
        let scale = (SIDE as f32 * 2.0 / long).min(room / short).min(1.0).max(SHORTEST / short);
        let fit = |length: f32| (length * scale).round().clamp(SHORTEST, LONGEST) as usize;
        let (to_width, to_height) = (fit(width), fit(height));
        let pixels = self.resize((0.0, width), (0.0, height), to_width, to_height);
        let turn = self.turns[0];
        let pixels = turn.apply(&pixels, to_width, to_height);
        if turn.transpose { (to_height, to_width, pixels) } else { (to_width, to_height, pixels) }
    }

    /// Stretches one region to another size.
    fn resize(&self, (x, width): (f32, f32), (y, height): (f32, f32), to_width: usize, to_height: usize) -> Vec<u8> {
        let columns = filter(x, width, self.width, to_width);
        let rows = filter(y, height, self.height, to_height);
        let mut out = Vec::with_capacity(to_width * to_height * 3);
        // Rows go first so only one shrunken row is ever held.
        let mut line = vec![0.0f32; self.width * 3];
        for (first, weights) in &rows {
            line.fill(0.0);
            for (row, weight) in self.data.chunks_exact(self.width * 3).skip(*first).zip(weights) {
                line.iter_mut().zip(row).for_each(|(sum, value)| *sum += *value as f32 * weight);
            }
            for (first, weights) in &columns {
                let mut pixel = [0.5f32; 3];
                for (source, weight) in line[first * 3..].chunks_exact(3).zip(weights) {
                    pixel.iter_mut().zip(source).for_each(|(sum, value)| *sum += value * weight);
                }
                out.extend(pixel.map(|value| value as u8));
            }
        }
        out
    }
}
