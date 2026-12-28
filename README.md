# Convex Image Moderation

[![npm version](https://img.shields.io/npm/v/convex-image-moderation)](https://www.npmjs.com/package/convex-image-moderation)

<!-- START: Include on https://convex.dev/components -->

<p>
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/yoav0gal/convex-image-moderation/main/docs/contact-sheet-still.webp">
    <img alt="A contact sheet of twelve photos that are checked one by one. Ten space photos get a green circle and scores of 0.12 or less. One blurred painting gets a yellow question mark at 0.84, and another a red cross at 0.93." src="https://raw.githubusercontent.com/yoav0gal/convex-image-moderation/main/docs/contact-sheet.webp">
  </picture>
</p>

**Check the photos your users upload, without sending them to another company.**
This [Convex component](https://convex.dev/components) runs two small image
models inside your own Convex deployment. They find nudity, sexual content and
gore, meaning blood, wounds and dead bodies. No API key and no server. When you
want a bigger model, add OpenAI or any other in one line.

```ts
const { decision } = await moderation.check(ctx, "avatar", { image });
// "allow", "review" or "block"
```

- **Private to start with.** Photos stay in your deployment, and the quickest
  check takes about a third of a second, network included.
- **Any model you like.** [OpenAI](#openai), a
  [rule in plain words](#rules-in-plain-words), a
  [Hugging Face model](#a-model-from-hugging-face), or
  [your own code](#your-own-check).
- **The rest of the job.** Background checks with retries,
  [user reports, a review queue](#reports-and-review) and moderator decisions.
- **Safe when unsure.** A photo that cannot be checked goes to review instead of
  passing.

The film above shows real answers from `nsfw()`. A circle is allowed, a question
mark waits for a person, and a cross is blocked.

**[Try it with your own photo](https://fortunate-turtle-145.convex.site)**,
right in the browser.

## Quickstart

```sh
npm install convex-image-moderation
```

Add the component. It needs Convex 1.47 or newer:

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

Then check a photo before you store it:

```ts
// convex/users.ts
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

That is a complete private setup. For posts that can appear a moment later,
[check in the background](#check-in-the-background).

## Private or external

**The built-in models are small on purpose**, so that they fit inside a Convex
function. They are good at one thing: `quick()` and `nsfw()` find nudity and
sexual content, and `quick()` also finds most gore. They do not see weapons,
hate or drugs or read what is written in a picture, and they
[make mistakes](#what-it-cannot-do). Bigger models at other companies look for
more. If you are fine with sharing the content, add one after them.

**Private.** Everything stays in your Convex deployment.

| Model         | Finds                                             | Needs            |
| ------------- | ------------------------------------------------- | ---------------- |
| `quick()`     | explicit photos and gore                          | nothing          |
| `nsfw()`      | nudity and sexual photos, and it is stricter      | nothing          |
| `openModel()` | what the Hugging Face model you pick was made for | two npm packages |

**External.** The content goes to another company.

| Model      | Finds                                                  | Who gets it                              | Needs               |
| ---------- | ------------------------------------------------------ | ---------------------------------------- | ------------------- |
| `openai()` | sexual, violent and self-harm photos, and more in text | OpenAI                                   | an OpenAI key, free |
| `rules()`  | whatever you describe, in photos and text              | Convex's AI Gateway and the model's host | a paid Convex plan  |
| `custom()` | up to you                                              | whoever your code calls                  | an action you write |

Mix them as you like:

```ts
post: { models: [quick(), nsfw(), openai()] },
```

The built-in ones always run first, and the others follow in order until one
blocks. So what a built-in model blocks never leaves your deployment.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/yoav0gal/convex-image-moderation/main/docs/where-dark.svg">
    <img alt="Photos go from your app into your Convex deployment, where quick(), nsfw() and openModel() check them. Hugging Face sends a model file and never gets a photo. Decision models, OpenAI and your own server get photos only if you add them." src="https://raw.githubusercontent.com/yoav0gal/convex-image-moderation/main/docs/where-light.svg">
  </picture>
</p>

## Check now

`check` runs in an action, for when somebody is waiting, as in the
[quickstart](#quickstart). It stores nothing. `image` can be a storage ID, a
`Blob` or an `ArrayBuffer`.

Run it when the person picks a photo, not when they press Save, and it feels
instant.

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

`submit` takes photos from Convex file storage. For photos somewhere else, such
as R2, use `check`.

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
[the demo](https://github.com/yoav0gal/convex-image-moderation/blob/main/example/src/App.tsx)
does.

If `onDecision` throws, its writes are undone and the decision stands. It is
called again with the current decision after 1 second, then after longer and
longer waits for about a day. A newer decision, new content or `remove` cancels
that, so an old decision never arrives late.

**Hide it again on every edit.** Set `visible: false` and submit the same ID.
That replaces the content and its decision, even a moderator's, and a late
result for the old one is ignored. Reports that nobody has answered stay, so an
edit cannot get rid of them. To make a block final, refuse the edit.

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

## Is it enough for the app stores?

It gives you the photo filter, the reports and the review queue. Neither store
says how good a filter has to be, and no filter promises approval. You still
need to:

- let people block each other, and show how to reach you
- have people accept your terms before they post, for Google Play
- answer reports in good time
- publish your rules against child abuse, for social, dating and random chat
  apps on Google Play
- check names, captions and other text too, if your app has them

For profile photos and logos, `[quick(), nsfw()]` with reports is a reasonable
start. For a public feed, where people post anything, add `storeRules`. It finds
much more, and sends the content to an outside model.
[What the app stores ask for](https://github.com/yoav0gal/convex-image-moderation/blob/main/docs/app-stores.md)
goes through it line by line.

## Models

### `quick()` and `nsfw()`

Start with both. They disagree about art: of 200 paintings of nudes, `nsfw()`
flagged 21% and `quick()` 2%. On 600 everyday photos both flagged about 1%. Take
only `quick()` when a nude painting is fine and every tenth of a second counts.

### OpenAI

Its moderation endpoint is free and reads text and photos. Pass your key to the
component:

```ts
const app = defineApp({ env: { OPENAI_API_KEY: v.optional(v.string()) } });
app.use(moderation, { env: { OPENAI_API_KEY: app.env.OPENAI_API_KEY } });
```

OpenAI gets a small copy of each photo, without the place and time it was taken.
Write `openai({ reads: ["text"] })` to keep photos away from it.

### Rules in plain words

Decision models answer a yes-or-no question with a probability. You write the
sentence, and any of them on the
[Convex AI Gateway](https://docs.convex.dev/ai-gateway) can judge it:

<p>
  <picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/yoav0gal/convex-image-moderation/main/docs/playground-dark-still.webp">
    <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/yoav0gal/convex-image-moderation/main/docs/playground-light-still.webp">
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/yoav0gal/convex-image-moderation/main/docs/playground-dark.webp">
    <img alt="The demo's playground. A photo of an astronaut next to a flag is blocked by the rule 'Shows a flag', allowed by 'Shows a weapon', and allowed by quick()." src="https://raw.githubusercontent.com/yoav0gal/convex-image-moderation/main/docs/playground-light.webp">
  </picture>
</p>

```ts
listing: {
  models: [
    quick(),
    rules(
      { weapon: "Shows or offers a gun, a knife or ammunition." },
      { model: "typesafe/jev-1.14", reads: ["text", "image"] },
    ),
  ],
},
```

The host gets a small copy of the photo. The gateway is asked to use only hosts
with a zero-data-retention policy that do not train on what they get. Convex
still keeps usage and billing records. A thousand photos cost from about $0.04.
[Decision models](https://github.com/yoav0gal/convex-image-moderation/blob/main/docs/decision-models.md)
compares the ones we ran on photos.

`storeRules` is a set of rules for what the App Store and Google Play want kept
out: sexual content, violence, hate, extremism, encouraging self-harm,
harassment, and selling drugs or weapons. It also reads what is written in a
picture:

```ts
post: {
  models: [quick(), nsfw(), rules(storeRules, { reads: ["text", "image"] })],
},
```

### A model from Hugging Face

`openModel()` downloads a small image classifier once and runs it in a Convex
Node.js action. Hugging Face never gets a photo:

```ts
const detect = openModel({
  repo: "afterglow-sh/nsfw-classifier-vision-mini",
  revision: "0d6c1236c73c368618f1511c1efbfc8e8f4172cd",
  file: "onnx/model.onnx",
});
```

This one takes about half a second, or 6 on a new machine. Not every model
works.
[Bring your own image model](https://github.com/yoav0gal/convex-image-moderation/blob/main/docs/open-models.md)
has the setup, the ones we tested and their licenses.

### Your own check

A `custom()` model is an action that returns a score from 0 to 1 for each
category, or null for content it cannot read. It can call any API or a server of
yours:

```ts
export const score = internalAction({
  args: customModelArgs,
  returns: customModelReturns,
  handler: async (_ctx, { text = "" }) => ({
    shouting: /[A-Z]{8}/.test(text) ? 1 : 0,
  }),
});
```

```ts
custom(internal.shouting.score, { reads: ["text"], review: { shouting: 1 } });
```

It gets the same small copy of a photo. Add `shrink: false` for the original,
which can say where it was taken.

### Limits

Every model gives scores from 0 to 1. At or above `review` a person is asked,
and at or above `block` the content is rejected:

```ts
photo: { models: [nsfw({ review: 0.4, block: 0.8 })] },
```

| Model      | `review`                   | `block`               |
| ---------- | -------------------------- | --------------------- |
| `nsfw()`   | 0.5                        | 0.85                  |
| `quick()`  | `explicit` 0.5, `gore` 0.3 | 0.85                  |
| `rules()`  | 0.5                        | 0.9                   |
| `openai()` | none                       | whatever OpenAI flags |

`quick()` and `openai()` take limits by category, such as
`quick({ review: { gore: 0.2 } })`. With limits, `openai()` counts only the
categories you name.

## What it cannot do

Read this before you rely on it.

- The built-in models look for sexual content and gore, and nothing else. They
  do not read. Of 14 pictures with a threat, an insult or an offer of drugs
  written on them, they let all 14 pass, and `storeRules` blocked all 14.
- It has no built-in model for text. `openai()` and `rules()` read text, and a
  `custom()` model can.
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
  photos with an unusual color profile, such as most CMYK files. iPhones save
  HEIC, so convert to JPEG in your app before you upload.
- It does not remove the place and time from the photos you store.
- `rules()` uses an alpha API of the Convex AI Gateway, which may change. A
  decision model can be talked into an answer by text inside a photo or a
  message, so do not let it be the only check that matters.

## Speed and cost

A check with both built-in models takes about 0.7 seconds and four function
calls, so the free plan's million calls a month cover about 250,000 photos.
[How it works](https://github.com/yoav0gal/convex-image-moderation/blob/main/docs/how-it-works.md)
has every measurement, how to make it faster, and how the models run.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/yoav0gal/convex-image-moderation/main/docs/speed-dark.svg">
    <img alt="Median time for one photo: quick() 0.36 seconds, rules() with a decision model 0.41, openModel() with a small model 0.52, nsfw() 0.54, and quick() and nsfw() together 0.73. About 0.15 seconds of each is the network." src="https://raw.githubusercontent.com/yoav0gal/convex-image-moderation/main/docs/speed-light.svg">
  </picture>
</p>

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

In tests, models that get a small copy get a one-pixel JPEG instead. A
`custom()` model with `shrink: false` gets the photo you pass, so do not let it
call a real API there.

## Try the demo

The [online demo](https://fortunate-turtle-145.convex.site) checks one photo
with the two built-in models and stores nothing. Its code is in
[`examples/live-demo`](https://github.com/yoav0gal/convex-image-moderation/tree/main/examples/live-demo).

The full example adds posts, reports and a review queue:

```sh
git clone https://github.com/yoav0gal/convex-image-moderation
cd convex-image-moderation
npm install
npm run dev
```

Then open http://localhost:5173 and post a photo. It runs on your machine and
needs no Convex account. Decision models do, and they are off until you run
`npx convex env set DECISION_MODELS on`. The backend is in
[`example/convex`](https://github.com/yoav0gal/convex-image-moderation/tree/main/example/convex),
and an app with an open model is in
[`examples/open-model`](https://github.com/yoav0gal/convex-image-moderation/tree/main/examples/open-model).

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/yoav0gal/convex-image-moderation/main/docs/demo-dark.png">
    <img alt="The demo app. A portrait is allowed and shows in the feed. A nude painting waits in the moderators' queue with a score of 0.84." src="https://raw.githubusercontent.com/yoav0gal/convex-image-moderation/main/docs/demo-light.png">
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
