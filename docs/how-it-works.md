# How it works

## The built-in models

`nsfw()` is
[Marqo/nsfw-image-detection-384](https://huggingface.co/Marqo/nsfw-image-detection-384),
a small vision transformer with 5.6 million weights. `quick()` is
[OwenElliott/image-safety-classifier-s](https://huggingface.co/OwenElliott/image-safety-classifier-s),
a [SwiftFormer](https://github.com/Amshaker/SwiftFormer) with 6.1 million.

On the test set of `quick()`'s author, it finds 98.3% of explicit pictures and
`nsfw()` 96.4%, while 98.1% and 98.7% of the safe ones pass. We have tried both
on paintings and everyday photos, not on explicit ones.

[`engine/`](../engine) holds a Rust program written for these two models. It
decodes the photo, applies its rotation, shrinks it as it goes so a 48 megapixel
JPEG needs about 14 MB on top of the file, and runs the network with 7-bit
weights and SIMD. On a laptop that takes 28 ms for `quick()` and 113 ms for
`nsfw()`. Long photos are cut into as many as four parts and the highest score
counts, so nothing hides at the edges. Images with transparency are scored on
white and on black, and faded or dark ones a second time with their contrast
restored.

Each engine with its weights is one WebAssembly file of about 6.5 MB. It runs in
the default Convex runtime, in an action of its own with 64 MB of memory. Each
photo gets a fresh instance that is thrown away afterwards. A third, half a
megabyte and without a model, makes the small copies.

Apart from that second look at faded pictures, scores stay close to the original
models in full precision, by about 0.006 on average for both. The most we saw
was 0.095 for `nsfw()` on 43 pictures and 0.13 for `quick()` on 300. They are
the same on every machine. In a clone of this repository, try your own pictures
with `npm run score -- photo.jpg`, or compare them with the original through
`uv run engine/compare.py photo.jpg`. Both take `--quick`.

## What is stored

Background checks run on the
[Workpool component](https://www.convex.dev/components/workpool). The component
keeps decisions, scores and reports in its own tables. It holds submitted text
only until there is a decision, and it never stores photos.

## Speed and cost

Measured from a laptop with a 54 KB photo and a Convex cloud dev deployment,
using `npm run bench`:

|                                 | Inside Convex | Median, with network | 95th percentile | 16 at once, each |
| ------------------------------- | ------------- | -------------------- | --------------- | ---------------- |
| An empty query, for the network |               | 151 ms               | 445 ms          |                  |
| `quick()`                       | 132 ms        | 355 ms               | 1072 ms         | 460 ms           |
| `nsfw()`                        | 332 ms        | 544 ms               | 1220 ms         | 732 ms           |
| `quick()` and `nsfw()`          | 524 ms        | 726 ms               | 853 ms          | 630 ms           |
| `rules()` with `jev-1.14`       | 197 ms        | 410 ms               | 1771 ms         | 463 ms           |

Two things keep a check quick:

- **Start early.** Run it when the person picks a photo, while they still look
  at the preview. It is usually done before they press Save.
- **Shrink the photo in your app.** Most of the time for a big one goes into
  uploading and decoding it. With 10 MB, `nsfw()` takes about 2 seconds.

After a quiet half hour the first check takes up to a second.

What a check uses on Convex:

- **Function calls:** four for `check` with a photo and both built-in models,
  counting your own action, and one more for a small copy. The free plan's
  million calls a month cover about 250,000 of them. `submit` uses a few more.
- **File egress:** none when you check bytes before storing them. Reading a
  stored photo counts, so the free gigabyte covers about 3,300 photos of 300 KB.
