# Convex Moderation

[![npm](https://img.shields.io/npm/v/convex-moderation)](https://www.npmjs.com/package/convex-moderation)
[![Test](https://github.com/yoav0gal/convex-moderation/actions/workflows/test.yml/badge.svg)](https://github.com/yoav0gal/convex-moderation/actions/workflows/test.yml)

A [Convex component](https://convex.dev/components) that decides whether a photo
or a message may be shown. Its built-in photo model runs **inside your own
Convex deployment**: no API key, no third party, no server to run.

```ts
const { decision } = await moderation.check(ctx, "avatar", { image });
// "allow", "review" or "block"
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.png">
  <img alt="The demo app. A portrait is allowed and shows in the feed. A nude painting and a message with an email address wait in the moderators' queue." src="docs/demo-light.png">
</picture>

- **Private photo checks.** An open image model, compiled to WebAssembly, runs
  in a normal Convex action. A check takes about 0.4 seconds.
- **Rules in plain words.** Write `"Shares a phone number"` and get a
  probability back for every message, through the Convex AI Gateway.
- **The rest of the job.** Background checks with retries, user reports, a
  review queue, moderator decisions, and a callback when anything changes.
- **Closed by default.** A photo that is broken, too big or animated goes to
  review. It is never allowed by accident.

## Install

```sh
npm install convex-moderation
```

It needs Convex 1.47 or newer.

```ts
// convex/convex.config.ts
import { defineApp } from "convex/server";
import moderation from "convex-moderation/convex.config";

const app = defineApp();
app.use(moderation);
export default app;
```

Run `npx convex dev` once so that `components.moderation` gets its types. Then
say what each kind of content has to pass:

```ts
// convex/moderation.ts
import { Moderation, nsfw } from "convex-moderation";
import { components } from "./_generated/api";

export const moderation = new Moderation(components.moderation, {
  policies: {
    avatar: { models: [nsfw()] },
  },
});
```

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

**Make it feel instant.** Run the check when the person picks a photo, while
they are still looking at the preview. It is usually done before they press
Save.

**Warm it up.** After a quiet half hour the first check takes about a second.
Checking an empty image, `{ image: new ArrayBuffer(0) }`, when the photo picker
opens loads the model early. It took 0.2 seconds off that second in our test. Do
this with a policy that has only `nsfw()`, because other models would be asked
too.

## Check in the background

Use `submit` in a mutation when content can appear a moment later. The check
starts once the mutation commits, and it is retried for up to about 6 minutes if
a model does not answer.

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
import { decisionArgs } from "convex-moderation";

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

Three things keep unchecked content hidden:

- **Hide it again on every edit.** Set `visible: false` and submit the same ID.
  That replaces the content and its decision, even a moderator's, and a late
  result for the old one is ignored. To make a block final, refuse the edit.
- **Keep `onDecision` simple.** If it throws, its writes are undone and the
  error is logged, but the decision stands and it is not called again.
- **Ask when it matters.** `moderation.get(ctx, "post", id)` always has the
  current decision.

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

## Models

Models in a policy run in order and stop at the first `block`, so put the free
ones first. Each one gets only the text or image it reads. **Photos stay in your
deployment only while `nsfw()` is the only model that reads them.** `openai()`
sends OpenAI every photo that `nsfw()` did not block, unless you write
`openai({ reads: ["text"] })`.

| Model      | Reads        | Runs on                                                                                       | Needs              |
| ---------- | ------------ | --------------------------------------------------------------------------------------------- | ------------------ |
| `nsfw()`   | images       | your deployment                                                                               | nothing            |
| `rules()`  | text         | the [Convex AI Gateway](https://docs.convex.dev/ai-gateway), asked not to keep or train on it | a paid Convex plan |
| `openai()` | text, images | [OpenAI's moderation endpoint](https://platform.openai.com/docs/guides/moderation), free      | an OpenAI key      |
| `custom()` | text, images | an action you write                                                                           | up to you          |

```ts
policies: {
  message: {
    models: [
      rules({
        contactInfo: "Shares a phone number, email address or social media handle.",
        scam: "Tries to get someone to pay or invest outside this app.",
      }),
    ],
  },
  photo: {
    models: [
      nsfw({ review: 0.4, block: 0.8 }),
      custom(internal.logos.score, {
        reads: ["image"],
        review: { competitorLogo: 0.6 },
      }),
    ],
  },
},
```

**Limits.** Every model gives scores from 0 to 1. A score at or above `review`
asks a person, and at or above `block` rejects. The defaults are 0.5 and 0.85
for `nsfw()`, and 0.5 and 0.9 for `rules()`. Without limits, `openai()` blocks
what OpenAI flags. With `openai({ block: { violence: 0.7 } })`, only the
categories you name count. For images OpenAI covers sexual content, violence and
self-harm, and the other categories read text only.

**Your own model** is an action that takes `customModelArgs` and returns a score
for every category you set a limit on. `reads` says whether it looks at text,
images or both:

```ts
export const score = internalAction({
  args: customModelArgs,
  returns: vScores,
  handler: async (_ctx, { text = "" }) => ({
    shouting: /[A-Z]{8}/.test(text) ? 1 : 0,
  }),
});
```

**OpenAI** needs its key passed to the component:

```ts
const app = defineApp({ env: { OPENAI_API_KEY: v.optional(v.string()) } });
app.use(moderation, { env: { OPENAI_API_KEY: app.env.OPENAI_API_KEY } });
```

## Speed and cost

Measured on a Convex cloud dev deployment with a 54 KB photo, using
`npm run bench`:

|                                 | Median | 95th percentile |
| ------------------------------- | ------ | --------------- |
| An empty query, for the network | 150 ms | 189 ms          |
| A photo check                   | 522 ms | 728 ms          |
| 16 photo checks at once, each   | 608 ms | 897 ms          |

A 10 MB photo takes about 2 seconds, and the first check after half an hour
without any about one.

What a check uses on Convex:

- **Function calls:** three for `check` with a photo, counting your own action.
  The free plan's million calls a month cover about 300,000 of them. `submit`
  uses a few more.
- **File egress:** none when you check bytes before storing them. Reading a
  stored photo counts, so the free gigabyte covers about 3,300 photos of 300 KB.
- **`rules()`:** about $0.015 per thousand short messages with the default
  model, billed by Convex.

## What it cannot do

Read this before you rely on it.

- `nsfw()` looks for sexual content and nothing else. It does not see violence,
  hate symbols, drugs or text inside a picture. `openai()` adds violence and
  self-harm for images. For the rest, bring your own model.
- **It is not a child safety tool.** It cannot tell anyone's age and does not
  match known abuse material. If you host photos from the public, learn what the
  law requires of you and use a service made for it, such as PhotoDNA or Thorn.
- It makes mistakes. Classical nudes score high, bare skin in sport can land in
  review, and explicit drawings can score low. Smooth abstract art, gradients
  and flat skin tones can score high. Where people upload graphics,
  `nsfw({ block: 1 })` leaves nearly all of those to a person. It looks at the
  picture as a whole, so nudity that fills only a small part of it can pass.
  Somebody determined can craft an image that fools it. Keep reports open and
  look at the queue.
- It reads JPEG, PNG and WebP up to 10 MB. JPEG and PNG can have 50 million
  pixels. WebP, progressive JPEG and interlaced PNG can have up to 8 million, or
  fewer with transparency or full color detail. GIF, HEIC and AVIF go to review,
  and so do animations, shapes longer than about 7:1, and photos with an unusual
  color profile, such as most CMYK files.
- `rules()` uses an alpha API of the Convex AI Gateway, which may change.

## How it works

The image model is
[Marqo/nsfw-image-detection-384](https://huggingface.co/Marqo/nsfw-image-detection-384),
a small vision transformer with 5.6 million weights. Its authors report 98.6%
accuracy on their own test set. We have tried it on paintings and everyday
photos, not on a set of explicit ones. [`engine/`](engine) holds a Rust program
written for this one model. It decodes the photo, applies its rotation, shrinks
it as it goes so a 48 megapixel JPEG needs about 14 MB on top of the file, and
runs the network with 7-bit weights and SIMD. Long photos are cut into as many
as four parts and the highest score counts, so nothing hides at the edges.
Images with transparency are scored on white and on black, and faded or dark
ones a second time with their contrast restored.

The whole engine with its weights is one 6.6 MB WebAssembly file. It runs in the
default Convex runtime, in an action of its own with 64 MB of memory. Each photo
gets a fresh instance that is thrown away afterwards.

Apart from that second look at faded pictures, scores stay close to the original
model in full precision. On our 43 photos and paintings they moved by 0.006 on
average and by 0.095 at most, and they are the same on every machine. In a clone
of this repository, try your own pictures with `npm run score -- photo.jpg`, or
compare them with the original through `uv run engine/compare.py photo.jpg`.

Background checks run on the
[Workpool component](https://www.convex.dev/components/workpool). The component
keeps decisions, scores and reports in its own tables. It holds submitted text
only until there is a decision, and it never stores photos.

## Testing your app

```ts
import { convexTest } from "convex-test";
import { register } from "convex-moderation/test";

const t = convexTest({ schema, modules });
register(t, "moderation", { nsfw: 0.9 }); // every photo scores 0.9
```

`nsfw` can also be a function of the image bytes. Stored files have no real URL
in `convex-test`, so before a test submits one, add
`vi.stubGlobal("fetch", async () => new Response("photo"))`.

## Try the demo

```sh
git clone https://github.com/yoav0gal/convex-moderation
cd convex-moderation
npm install
npm run dev
```

Then open http://localhost:5173. It runs on your machine and needs no Convex
account, except for the box that tries out `rules()`. The backend is in
[`example/convex`](example/convex).

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md)
explains how to run the tests and rebuild the engine.

Licensed under [Apache 2.0](LICENSE). The image model is by Marqo, under the
same license. See [NOTICE](NOTICE).
