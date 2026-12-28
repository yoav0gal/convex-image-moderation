# Convex Image Moderation

[![Test](https://github.com/yoav0gal/convex-image-moderation/actions/workflows/test.yml/badge.svg)](https://github.com/yoav0gal/convex-image-moderation/actions/workflows/test.yml)

<!-- START: Include on https://convex.dev/components -->

<p>
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/contact-sheet-still.webp">
    <img alt="A contact sheet of twelve photos that are checked one by one. Ten space photos get a green circle and scores of 0.12 or less. One blurred painting gets a yellow question mark at 0.84, and another a red cross at 0.93." src="docs/contact-sheet.webp">
  </picture>
</p>

**Check the photos your users upload, inside your own Convex deployment.** This
[Convex component](https://convex.dev/components) comes with two small image
models that run there. No API key, no third party, no server to run. When you
want more, you can plug in any other model.

```ts
const { decision } = await moderation.check(ctx, "avatar", { image });
// "allow", "review" or "block"
```

The marks above are real answers from `nsfw()`, with its scores on the film
edge. A circle is allowed, a question mark waits for a person, and a cross is
blocked.

- **Fast and private.** The quickest built-in model answers in about a third of
  a second, network included. The photo never leaves your deployment.
- **Open to any model.** Write a rule in plain words and pick a
  [decision model](#rules-in-plain-words) by name, run a
  [model from Hugging Face](#a-model-from-hugging-face), or call
  [anything else](#anything-else) from an action.
- **The rest of the job.** Background checks with retries, user reports, a
  review queue, moderator decisions, and a callback when anything changes.
- **Closed by default.** A photo that cannot be checked, because it is broken,
  too big or animated, goes to review instead of passing.

It checks text as well.

## Quickstart

```sh
npm install convex-image-moderation
```

It needs Convex 1.47 or newer. Add the component:

```ts
// convex/convex.config.ts
import { defineApp } from "convex/server";
import moderation from "convex-image-moderation/convex.config";

const app = defineApp();
app.use(moderation);
export default app;
```

Run `npx convex dev` once so that `components.moderation` gets its types. Then
say what each kind of content has to pass:

```ts
// convex/moderation.ts
import { Moderation, nsfw, quick } from "convex-image-moderation";
import { components } from "./_generated/api";

export const moderation = new Moderation(components.moderation, {
  policies: {
    avatar: { models: [quick(), nsfw()] },
  },
});
```

This is the setup we recommend, and photos never leave your deployment.
`quick()` looks for explicit content and gore, and `nsfw()` is stricter about
nudity.

Then check a photo [while somebody waits](#check-now) or
[in the background](#check-in-the-background).

## Pick a model

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/speed-dark.svg">
    <img alt="Median time for one photo: quick() 0.36 seconds, rules() with a decision model 0.41, openModel() with a small model 0.52, nsfw() 0.54, and quick() and nsfw() together 0.73. About 0.15 seconds of each is the network." src="docs/speed-light.svg">
  </picture>
</p>

| Model         | Finds                                                    | Photos go to                    | Needs               |
| ------------- | -------------------------------------------------------- | ------------------------------- | ------------------- |
| `quick()`     | explicit content and gore                                | nobody                          | nothing             |
| `nsfw()`      | nudity and sexual content, and it is stricter            | nobody                          | nothing             |
| `rules()`     | whatever you describe, in photos and text                | the host of the model you pick  | a paid Convex plan  |
| `openModel()` | what the Hugging Face model you pick was made for        | nobody                          | two npm packages    |
| `openai()`    | sexual content, violence and self-harm, and more in text | OpenAI, free                    | an OpenAI key       |
| `custom()`    | up to you                                                | wherever your action sends them | an action you write |

"Nobody" means that photos stay in your Convex deployment.

A policy can list several. The built-in ones always run first, at the same time.
Then the others run in order until one blocks. So a photo that a built-in model
blocks never leaves your deployment. Each model gets only the text or image it
reads.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/where-dark.svg">
    <img alt="Photos go from your app into your Convex deployment, where nsfw(), quick() and openModel() score them. Hugging Face sends a model file and never gets a photo. Decision models, OpenAI and your own server get photos only if you add them." src="docs/where-light.svg">
  </picture>
</p>

### `quick()` or `nsfw()`

`quick()` is a model made for phones. It looks at 224 by 224 pixels where
`nsfw()` looks at 384 by 384, so it has about a third of the pixels to go
through. It also knows gore, which `nsfw()` does not.

They disagree about art. Of 200 paintings of nudes, `nsfw()` flagged 21% and
`quick()` 2%. On 600 everyday photos both flagged about 1%. So start with both,
and take only `quick()` when a nude painting is fine and every tenth of a second
counts. [How they work](#how-it-works) has what their authors measured.

### Rules in plain words

Decision models answer a yes-or-no question with a probability. You write the
sentence, and any of them on the
[Convex AI Gateway](https://docs.convex.dev/ai-gateway) can judge it:

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/playground-dark.webp">
    <img alt="The demo's playground. A photo of an astronaut next to a flag is blocked by the rule 'Shows a flag', allowed by 'Shows a weapon', and allowed by quick()." src="docs/playground-light.webp">
  </picture>
</p>

```ts
listing: {
  models: [
    quick(),
    rules(
      {
        weapon: "Shows or offers a gun, a knife or ammunition.",
        contactInfo: "Shows a phone number, email address or social media handle.",
      },
      { model: "typesafe/jev-1.14", reads: ["text", "image"] },
    ),
  ],
},
```

To try another model, change its name. We ran 24 of them on photos, from Google,
Microsoft, Cloudflare and others, and most answered within 0.4 seconds.
[Decision models](docs/decision-models.md) has the results, the prices, and how
to use one that Convex does not host.

`rules()` reads only text unless you add `reads`. The model's host gets a small
JPEG copy instead of the photo, without the place and time it was taken. A
transparent one is shown twice, on white and on black. The gateway is asked to
use only hosts that keep nothing and train on nothing. With the default model a
thousand photos cost from about $0.04, and a thousand short messages about
$0.015.

### What the app stores ask for

The App Store and Google Play want apps to keep some things out of what users
post. `storeRules` is our reading of that, as rules you can use right away:

```ts
import { nsfw, quick, rules, storeRules } from "convex-image-moderation";

post: {
  models: [
    quick(),
    nsfw(),
    rules(storeRules, { reads: ["text", "image"] }),
  ],
},
```

It covers sexual content, violence, hate, extremism, encouraging self-harm,
harassment, and selling drugs or weapons. Add your own with
`{ ...storeRules, spam: "Advertises something." }`. It cannot promise that a
store approves your app, and a filter is only part of
[what they require](docs/app-stores.md).

### A model from Hugging Face

Pick a small image classifier and pin its commit:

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

```ts
photo: {
  models: [
    nsfw(),
    custom(internal.detector.score, {
      reads: ["image"],
      review: { nsfw: 0.5 },
    }),
  ],
},
```

It runs in a Convex Node.js action, so it needs
`npm install onnxruntime-web sharp` and a few lines in `convex.json`. Not every
model works, and its size decides the speed. This one has 5 million weights and
takes about half a second, or 6 on a new machine. Popular ones with 86 million
take about 3. [Bring your own image model](docs/open-models.md) has the setup,
the exact formats, the models we tested, their licenses, and how to use a server
of your own for the rest.

### Anything else

A `custom()` model is an action that takes `customModelArgs` and returns a score
for every category you set a limit on, or null for content it cannot read. It
can call any API, a server of yours, or no model at all:

```ts
export const score = internalAction({
  args: customModelArgs,
  returns: customModelReturns,
  handler: async (_ctx, { text = "" }) => ({
    shouting: /[A-Z]{8}/.test(text) ? 1 : 0,
  }),
});
```

It gets the original photo. Add `shrink: true` to get the small copy without
metadata instead, which is faster to send on.

`openai()` always gets the small copy, and needs its key passed to the
component:

```ts
const app = defineApp({ env: { OPENAI_API_KEY: v.optional(v.string()) } });
app.use(moderation, { env: { OPENAI_API_KEY: app.env.OPENAI_API_KEY } });
```

It gets every photo that the models before it did not block, unless you write
`openai({ reads: ["text"] })`.

## Check now

Use `check` in an action when somebody is waiting for the answer. It stores
nothing.

Checking the bytes before you store them means a rejected photo never reaches
your storage:

```ts
export const setAvatar = action({
  args: { photo: v.bytes() },
  handler: async (ctx, { photo }) => {
    const { decision } = await moderation.check(ctx, "avatar", {
      image: photo,
    });
    if (decision !== "allow") return { ok: false };
    const image = await ctx.storage.store(new Blob([photo]));
    await ctx.runMutation(internal.users.saveAvatar, { image });
    return { ok: true };
  },
});
```

`image` can be a storage ID, a `Blob` or an `ArrayBuffer`.

Run the check when the person picks a photo, not when they press Save, and it
[feels instant](#speed-and-cost).

## Check in the background

Use `submit` in a mutation when content can appear a moment later. The check
starts once the mutation commits, and it is retried for up to about 6 minutes if
a model does not answer. Give the policy an `onDecision` mutation to hear about
the result:

```ts
// convex/moderation.ts
export const moderation: Moderation<"post"> = new Moderation(
  components.moderation,
  {
    policies: {
      post: { models: [nsfw()], onDecision: internal.posts.onDecision },
    },
  },
);
```

```ts
// convex/posts.ts
import { decisionArgs } from "convex-image-moderation";

export const create = mutation({
  args: { image: v.id("_storage") },
  handler: async (ctx, { image }) => {
    const id = await ctx.db.insert("posts", { image, visible: false });
    await moderation.submit(ctx, "post", id, { image });
  },
});

export const onDecision = internalMutation({
  args: { ...decisionArgs, id: v.id("posts") },
  handler: async (ctx, { id, decision }) => {
    if (!(await ctx.db.get("posts", id))) return;
    await ctx.db.patch("posts", id, { visible: decision === "allow" });
  },
});
```

`onDecision` runs in the same transaction as every decision, whether it comes
from a model, from reports or from a moderator. The type on `moderation` is
there because the callback points back into your own API, which TypeScript
cannot infer in a circle.

**Ask the component before you show anything.** `visible` is your copy of the
decision. It makes the feed fast, and it can be out of date if `onDecision` ever
has a bug. The component always knows, so let it have the last word:

```ts
export const feed = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const posts = await ctx.db
      .query("posts")
      .withIndex("by_visible", (q) => q.eq("visible", true))
      .order("desc")
      .paginate(paginationOpts);
    const page = [];
    for (const post of posts.page) {
      const standing = await moderation.get(ctx, "post", post._id);
      if (standing?.decision === "allow") page.push(post);
    }
    return { ...posts, page };
  },
});
```

A page leaves hidden posts out, so it can come back short or even empty. Load
the next one while the list is empty and `status` is `"CanLoadMore"`, as
[the demo](example/src/App.tsx) does.

If `onDecision` throws, its writes are undone and the decision stands. It is
called again with the current decision after 1 second, then after longer and
longer waits for about a day. A newer decision, new content or `remove` cancels
that, so an old decision never arrives late.

**Hide it again on every edit.** Set `visible: false` and submit the same ID.
That replaces the content and its decision, even a moderator's, and a late
result for the old one is ignored. To make a block final, refuse the edit.

## Limits

Every model gives scores from 0 to 1. A score at or above `review` asks a
person, and at or above `block` rejects:

```ts
photo: { models: [nsfw({ review: 0.4, block: 0.8 })] },
```

The defaults are 0.5 and 0.85 for `nsfw()`, and 0.5 and 0.9 for `rules()`.
`quick()` takes limits by category, `quick({ review: { gore: 0.2 } })`. They
start at 0.5 and 0.85 for `explicit`, and at 0.3 and 0.85 for `gore`. Without
limits, `openai()` blocks what OpenAI flags. With
`openai({ block: { violence: 0.7 } })`, only the categories you name count. For
images OpenAI covers sexual content, violence and self-harm, and the other
categories read text only.

## Reports and review

```ts
// Anyone signed in. Each person counts once.
await moderation.report(ctx, "post", postId, { by: userId, reason: "Spam" });

// Moderators only.
const { page } = await moderation.list(ctx, { paginationOpts });
await moderation.resolve(ctx, "post", postId, {
  version, // from the listed item
  decision: "allow",
  by: userId,
});

// When the content is deleted.
await moderation.remove(ctx, "post", postId);
```

`version` says what the moderator looked at. If the author replaced it or
somebody else decided in the meantime, `resolve` throws instead of approving
something nobody saw.

A component cannot see who is calling, so check permissions in your own
functions before you call `list` or `resolve`. `get` returns the current
decision without naming anybody who reported it, so it is safe to show the
author.

One report sends an allowed item to review. Set `reviewAfterReports` on the
policy to ask for more. You can also report content that was never submitted.
After a moderator allows something, only new people can report it back into the
queue.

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

Three things keep a check quick:

- **Start early.** Run it when the person picks a photo, while they still look
  at the preview. It is usually done before they press Save.
- **Shrink the photo in your app.** Most of the time for a big one goes into
  uploading and decoding it. With 10 MB, `nsfw()` takes about 2 seconds.
- **Warm up.** After a quiet half hour the first check takes up to a second.
  Checking an empty image, `{ image: new ArrayBuffer(0) }`, when the photo
  picker opens loads a built-in model early. Use a policy without other models
  for that, because they would be asked too.

What a check uses on Convex:

- **Function calls:** four for `check` with a photo and both built-in models,
  counting your own action, and one more for a small copy. The free plan's
  million calls a month cover about 250,000 of them. `submit` uses a few more.
- **File egress:** none when you check bytes before storing them. Reading a
  stored photo counts, so the free gigabyte covers about 3,300 photos of 300 KB.

## What it cannot do

Read this before you rely on it.

- The built-in models look for sexual content and gore, and nothing else. They
  do not see weapons, hate symbols, drugs or text inside a picture. Write
  [a rule](#rules-in-plain-words) for those.
- `quick()` misses gore more often than nudity. Its author reports that it finds
  75% of it, and calls their gore examples too few.
- **It is not a child safety tool.** It cannot tell anyone's age and does not
  match known abuse material. If you host photos from the public, learn what the
  law requires of you and use a service made for it, such as PhotoDNA or Thorn.
- `nsfw()` makes mistakes. Classical nudes score high, bare skin in sport can
  land in review, and explicit drawings can score low. Smooth abstract art,
  gradients and flat skin tones can score high. Where people upload graphics,
  `nsfw({ block: 1 })` leaves nearly all of those to a person. It looks at the
  picture as a whole, so nudity that fills only a small part of it can pass.
  Somebody determined can craft an image that fools it. Keep reports open and
  look at the queue.
- It reads JPEG, PNG and WebP up to 10 MB. JPEG and PNG can have 50 million
  pixels. WebP, progressive JPEG and interlaced PNG can have up to 8 million, or
  fewer with transparency or full color detail. GIF, HEIC, AVIF and lossless
  JPEG go to review, and so do animations, shapes longer than about 7:1, and
  photos with an unusual color profile, such as most CMYK files.
- `rules()` uses an alpha API of the Convex AI Gateway, which may change. A
  decision model can be talked into an answer by text inside a photo or a
  message, so do not let it be the only check that matters.

## How it works

`nsfw()` is
[Marqo/nsfw-image-detection-384](https://huggingface.co/Marqo/nsfw-image-detection-384),
a small vision transformer with 5.6 million weights. `quick()` is
[OwenElliott/image-safety-classifier-s](https://huggingface.co/OwenElliott/image-safety-classifier-s),
a [SwiftFormer](https://github.com/Amshaker/SwiftFormer) with 6.1 million.

On the test set of `quick()`'s author, it finds 98.3% of explicit pictures and
`nsfw()` 96.4%, while 98.1% and 98.7% of the safe ones pass. We have tried both
on paintings and everyday photos, not on explicit ones.

[`engine/`](engine) holds a Rust program written for these two models. It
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

Background checks run on the
[Workpool component](https://www.convex.dev/components/workpool). The component
keeps decisions, scores and reports in its own tables. It holds submitted text
only until there is a decision, and it never stores photos.

## Testing your app

```ts
import { convexTest } from "convex-test";
import { register } from "convex-image-moderation/test";

const t = convexTest({ schema, modules });
register(t, "moderation", { nsfw: 0.9 }); // every photo scores 0.9
```

`explicit` and `gore` do the same for `quick()`. Each can also be a function of
the image bytes. Stored files have no real URL in `convex-test`, so before a
test submits one, add
`vi.stubGlobal("fetch", async () => new Response("photo"))`.

In tests, `rules()`, `openai()` and `custom()` with `shrink` get a one-pixel
JPEG instead of a small copy. A `custom()` model without `shrink` gets the photo
you pass, so do not let it call a real API there.

## Try the demo

```sh
git clone https://github.com/yoav0gal/convex-image-moderation
cd convex-image-moderation
npm install
npm run dev
```

Then open http://localhost:5173 and post a photo. It runs on your machine and
needs no Convex account. Decision models do, and they are off until you run
`npx convex env set DECISION_MODELS on`. The backend is in
[`example/convex`](example/convex), and an app with an open model is in
[`examples/open-model`](examples/open-model).

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.png">
    <img alt="The demo app. A portrait is allowed and shows in the feed. A nude painting waits in the moderators' queue with a score of 0.84." src="docs/demo-light.png">
  </picture>
</p>

<!-- END: Include on https://convex.dev/components -->

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md)
explains how to run the tests and rebuild the engine.

Licensed under [Apache 2.0](LICENSE). The model behind `nsfw()` is by Marqo,
under the same license, and the one behind `quick()` is by Owen Elliott, under
the MIT license. See [NOTICE](NOTICE). The space photos are by NASA, and the
paintings by Velázquez and Modigliani.
