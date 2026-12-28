# Bring your own image model

The built-in models look for sexual content and gore. When you want a second
opinion or another category, you can add an open model from Hugging Face. There
are two ways, and neither sends photos to somebody else's service.

If you only want to describe what to look for, a
[decision model](decision-models.md) is quicker and needs no setup, but its host
gets a copy of the photo.

|                 | In Convex, with `openModel()`                       | On your own server                                |
| --------------- | --------------------------------------------------- | ------------------------------------------------- |
| Models          | Image classifiers in ONNX format, up to about 90 MB | Anything you can run                              |
| Photos go to    | your Convex deployment                              | your Convex deployment, then your server          |
| Time per check  | about half a second with a small model              | depends on your machine                           |
| You look after  | nothing                                             | a server, its address and its token               |
| Working example | [`examples/open-model`](../examples/open-model)     | [`examples/self-hosted`](../examples/self-hosted) |

Both are ordinary `custom()` models, so limits, retries, reports and the review
queue work as usual. Put `nsfw()` first. It is much faster, and what it blocks
never reaches the slower model.

## In Convex

Install the two packages that decode photos and run the model. They are
optional, and nothing else in this component loads them.

```sh
npm install onnxruntime-web sharp
```

Convex has to install them on its side instead of bundling them, and the model
wants memory:

```json
// convex.json
{
  "node": {
    "defaultMemoryMb": 2048,
    "externalPackages": ["onnxruntime-web", "sharp"]
  }
}
```

`defaultMemoryMb` needs Convex 1.51 and applies to all your Node.js actions,
which are billed for that size. Convex calls it a beta. Without it actions get
512 MB, which is too little for this model. Starting the software that runs
models takes several hundred megabytes for a moment, even for a small one.

Load the model at the top of a Node.js file, so that it stays in memory between
checks:

```ts
// convex/detector.ts
"use node";
import { customModelArgs, customModelReturns } from "convex-image-moderation";
import { openModel } from "convex-image-moderation/onnx";
import { internalAction } from "./_generated/server";

const detect = openModel({
  repo: "afterglow-sh/nsfw-classifier-vision-mini",
  revision: "0d6c1236c73c368618f1511c1efbfc8e8f4172cd",
  file: "onnx/model.onnx",
});

export const score = internalAction({
  args: customModelArgs,
  returns: customModelReturns,
  handler: async (_ctx, { image }) => await detect(image),
});
```

**Pick a small model.** Its size decides how long you wait. This one has 5
million weights and answers in about half a second. The popular ones have 86
million and take five times as long.

Then use it in a policy. The names in `review` and `block` are the model's own
labels:

```ts
photo: {
  models: [
    nsfw(),
    custom(internal.detector.score, {
      reads: ["image"],
      shrink: false, // the original, because it stays in your deployment
      review: { nsfw: 0.5 },
    }),
  ],
},
```

Annotate the constant, `moderation: Moderation<"photo">`, because the policy now
points into your own API.

### Which models work

`openModel()` reads the settings in the repository and refuses the ones it does
not know how to follow. It cannot tell whether the settings themselves are
right, so compare a few scores with the model's page. It needs:

- **A public Hugging Face repository** with `config.json` and an ONNX file, and
  with `preprocessor_config.json` unless it is a timm model. Many authors
  include one, and [onnx-community](https://huggingface.co/onnx-community) has
  conversions of popular models.
- **An image classifier** with one image as input and an output named `logits`.
  Object detectors, CLIP and models that answer in words do not work.
- **A preprocessor that squashes the photo to a fixed size**, as ViT and Swin
  models do, and then only rescales and normalizes RGB colors. Models that crop,
  pad or reorder the colors are refused. A crop would also leave something
  outside it that nobody looked at. The settings need `size` with a `width` and
  a `height`. If `image_processor_type` is not a ViT one, they also have to
  spell out `resample` and `"do_center_crop": false`, because many types crop
  when they say nothing. A timm model needs `"crop_mode": "squash"` and
  `"crop_pct": 1.0` in its `pretrained_cfg`.
- **A small enough file.** The default, `onnx/model_q4.onnx`, has 4-bit weights
  and is 58 MB for a model of ViT-Base size. Files over 60 MB are refused unless
  you raise `maxBytes`, because they do not fit in 512 MB of memory.
- **A full commit hash** as `revision`, so that nobody can change the model
  under you. You find it under "Files and versions".

If the model has no names for its labels, does not number them from 0, or has
poor ones, pass your own with `labels: ["safe", "unsafe"]`, in the model's
order.

It reads JPEG, PNG and WebP. Photos over 5 MB are too big for a Node.js action.
Those, animations and photos longer than 3:1 go to review. Shrink photos in your
app before you upload them, which also makes everything faster.

Bigger models come in several files. For this popular one, with 86 million
weights, the 8-bit file stays closer to the original than the default and takes
the same time:

```ts
const detect = openModel({
  repo: "onnx-community/nsfw_image_detection-ONNX",
  revision: "1ceb3c7fe1e9f3f2507e6df577437f23a9149fd5",
  file: "onnx/model_quantized.onnx",
  maxBytes: 90_000_000,
});
```

### Models we ran

| Model                                                                                                                                                                                      | Commit                                     | License                                        | Labels           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ | ---------------------------------------------- | ---------------- |
| [afterglow-sh/nsfw-classifier-vision-mini](https://huggingface.co/afterglow-sh/nsfw-classifier-vision-mini), the fast one                                                                  | `0d6c1236c73c368618f1511c1efbfc8e8f4172cd` | Apache 2.0                                     | `sfw`, `nsfw`    |
| [Falconsai/nsfw_image_detection](https://huggingface.co/Falconsai/nsfw_image_detection), as [converted by onnx-community](https://huggingface.co/onnx-community/nsfw_image_detection-ONNX) | `1ceb3c7fe1e9f3f2507e6df577437f23a9149fd5` | Apache 2.0. The conversion does not state one. | `normal`, `nsfw` |
| [AdamCodd/vit-base-nsfw-detector](https://huggingface.co/AdamCodd/vit-base-nsfw-detector), about three times as slow                                                                       | `8587de998f441aac03fdd57a85d2e4cb808c7d64` | Apache 2.0                                     | `sfw`, `nsfw`    |

The first one flags nudity more often than the built-in models. At 0.5 it
flagged 113 of 200 paintings of nudes and none of 200 everyday photos. Its
authors trained it on 20,000 pictures, say that few of them were real explicit
photos, and call its testing limited. So use it next to the built-in models, not
instead of them. On 100 pictures its scores were within 0.006 of the original on
average and 0.06 at most.

How far the scores of the other two are from the full-precision model in Hugging
Face's own pipeline, on 31 paintings and everyday photos:

| Model     | 4-bit file                     | 8-bit file                     |
| --------- | ------------------------------ | ------------------------------ |
| Falconsai | 0.008 on average, 0.18 at most | 0.004 on average, 0.05 at most |
| AdamCodd  | 0.021 on average, 0.16 at most | 0.015 on average, 0.10 at most |

This shows that the models run correctly here. It does not say how good they are
at their job, so try your own photos before you trust one.

Four-bit weights can cost another model more. A general Swin classifier with a
thousand labels changed its first answer on 10 of the 31.

We also tried an open
[violence detector](https://huggingface.co/jaranohaal/vit-base-violence-detection).
It ran, and it called a photo of a dog violent. A popular category does not mean
there is a good open model for it.

**Licenses.** The model you choose has its own license, and this package's
license does not cover it. Check the original model as well as the conversion,
which often leaves the license out. Some popular detectors forbid commercial
use.

### Time and memory

Most popular detectors are ViT-Base models with 86 million weights. The built-in
ones and Afterglow's have 5 or 6 million, and that is nearly all of the
difference in speed.

Measured on a Convex cloud dev deployment with a 54 KB photo, a few minutes
after deploying, network included:

| Model and memory               | A usual check      | The first on a new machine |
| ------------------------------ | ------------------ | -------------------------- |
| Afterglow, 2048 MB             | 0.5 s              | about 6 s                  |
| Falconsai, 2048 MB, 4-bit file | 2.6 to 3.5 s       | about 8 s                  |
| Falconsai, 2048 MB, 8-bit file | 3.3 s              | not measured               |
| Falconsai, 512 MB, 4-bit file  | 8 to 12 s          | 21 to 27 s                 |
| Afterglow, 512 MB              | runs out of memory | runs out of memory         |

In the first minutes after a deploy, Convex may give actions more memory than
you set, so they look faster than they will be.

The free plan includes 20 GB-hours a month. With Falconsai that is about 11,000
checks. A smaller model gets you more, because you pay for time.

A new machine starts after a deploy, after a quiet while, and when many people
upload at once. So use `submit`, where nobody waits, unless a few seconds now
and then are fine. If Hugging Face is down when a new machine starts, the check
is retried and then goes to review.

## On your own server

Some models have no ONNX file, are too big, or need a GPU. You can run those on
a machine that you control.
[`examples/self-hosted/server.py`](../examples/self-hosted/server.py) is a small
server for any image classifier that Hugging Face's `pipeline` can load. It
starts with
[Freepik/nsfw_image_detector](https://huggingface.co/Freepik/nsfw_image_detector)
(MIT), which gives four levels: `neutral`, `low`, `medium` and `high`.

Copy [`detector.ts`](../examples/self-hosted/detector.ts) into your `convex`
folder. Make a token, tell Convex about it and about the server's address, and
start the server with the same token:

```sh
export TOKEN=$(openssl rand -hex 32)
npx convex env set DETECTOR_TOKEN "$TOKEN"
npx convex env set DETECTOR_URL https://detector.example.com
uv run server.py
```

```ts
custom(internal.detector.score, {
  reads: ["image"],
  review: { medium: 0.3, high: 0.3 },
}),
```

The server only listens on its own machine. For a Convex cloud deployment, put
it behind an HTTPS proxy that you trust. A wrong token or a server that is down
sends photos to review, and so does a redirect, because it could carry the photo
somewhere else.

## Where photos go

- **`quick()`, `nsfw()` and `openModel()`** keep them in your Convex deployment,
  in memory. `openModel()` asks Hugging Face for the model's files, so Hugging
  Face sees that a server downloads that model. It gets nothing about the photo.
- **Your own server** gets a small copy of every photo that the models before it
  did not block, or the original with `shrink: false`. What happens to it there
  is up to you.
- **Convex** hosts your deployment, and it stores the photos you put in file
  storage.

This describes what the code does. It is not legal advice, and it says nothing
about models or servers that you add yourself.
