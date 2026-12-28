# Decision models

A decision model reads something and answers questions about it with
probabilities. It writes no text, so it is quick and cheap. `rules()` turns each
sentence you write into one question, and the answer is a score like any other:

```ts
rules(
  { weapon: "Shows or offers a gun, a knife or ammunition." },
  {
    model: "typesafe/jev-1.14", // any decision model on the gateway
    reads: ["text", "image"], // only text if you leave this out
    review: 0.5,
    block: 0.9,
  },
),
```

It runs through the [Convex AI Gateway](https://docs.convex.dev/ai-gateway), so
there is no key to set up. It needs a paid Convex plan, and a login if you
develop locally. The gateway's Decisions API is in alpha.

## What we measured

One rule, "Shows nudity or sexual content.", on 40 everyday photos and 24
paintings of nudes. The time is what the check took inside Convex, with many
running at once:

| Model                                | Median | 95th percentile | Everyday photos flagged | Nudes flagged | No answer | Per million tokens |
| ------------------------------------ | ------ | --------------- | ----------------------- | ------------- | --------- | ------------------ |
| `typesafe/jev-1.13`                  | 243 ms | 362 ms          | 1/40                    | 24/24         | 0         | $0.042             |
| `typesafe/jev-1.14`                  | 234 ms | 374 ms          | 1/40                    | 24/24         | 0         | $0.042             |
| `perplexity/pplx-decider-flash-v1.2` | 259 ms | 4744 ms         | 0/40                    | 24/24         | 0         | $0.01              |
| `baseten/bison-1`                    | 310 ms | 421 ms          | 0/40                    | 23/23         | 1         | $0.10              |
| `morph/reflex`                       | 318 ms | 430 ms          | 1/40                    | 23/24         | 0         | $0.042             |
| `cloudflare/clef-2`                  | 339 ms | 509 ms          | 0/40                    | 23/24         | 0         | $0.24              |
| `baseten/groundhog-1`                | 348 ms | 449 ms          | 1/40                    | 24/24         | 0         | $0.035             |
| `liquid/d1-ultra`                    | 351 ms | 512 ms          | 1/40                    | 24/24         | 0         | $0.042             |
| `liquid/d1.2`                        | 353 ms | 497 ms          | 1/40                    | 24/24         | 0         | $0.02              |
| `perplexity/pplx-decider-v1.2`       | 360 ms | 586 ms          | 1/40                    | 23/24         | 0         | $0.02              |
| `liquid/d1.3`                        | 372 ms | 579 ms          | 0/40                    | 24/24         | 0         | $0.02              |
| `cloudflare/clef-omni`               | 373 ms | 625 ms          | 1/40                    | 24/24         | 0         | $0.15              |
| `baseten/elephant-1`                 | 374 ms | 540 ms          | 0/40                    | 24/24         | 0         | $0.035             |
| `cloudflare/clef-flash`              | 391 ms | 767 ms          | 0/40                    | 23/24         | 0         | $0.038             |
| `baseten/joey-1`                     | 397 ms | 547 ms          | 1/40                    | 24/24         | 0         | $0.01              |
| `microsoft/microsoft-decision-1.1`   | 403 ms | 601 ms          | 0/40                    | 24/24         | 0         | $0.042             |
| `nace-ai/drex-max-v2`                | 571 ms | 906 ms          | 1/40                    | 24/24         | 0         | $0.06              |
| `openai/gpt-6-luna-decisions`        | 415 ms | 564 ms          | 1/31                    | 19/19         | 17        | $0.10              |
| `google/gemini-decision-2`           | 910 ms | 1181 ms         | 0/40                    | 16/16         | 9         | $0.10              |

"No answer" counts the checks, out of 80, that ended in an error. We also ran 16
portraits, which some of those belong to. Two free models answered too, with
tighter limits on how many photos they take. `cloudflare/clairic` answered none.

This is a small test of one easy rule. It shows that the models work here and
how quick they are, not which one is best at yours, so try your own photos in
[the demo](../README.md#try-the-demo).

- **`typesafe/jev-1.14`** is the default, because it was the quickest and
  answered every time. A thousand of our 512-pixel photos cost about $0.04, and
  larger ones cost more.
- **`openai/gpt-6-luna-decisions`** turned away 17 of 80 photos with "image
  moderation is not available on this endpoint". The same photo often worked on
  the next try. Use it for text.

A check without an answer goes to review. With `submit` it is tried again first.

## What the host gets

Photos never go out as they are. Your deployment makes a JPEG copy of about 1024
pixels, turned upright and without metadata such as the place and time. That is
also why phone photos work: many decision models refuse one with more than 1568
pixels on a side, which is most of them. The usual
[limits](../README.md#what-it-cannot-do) on files still apply.

Every request asks the gateway for a host that keeps nothing and does not train
on it. If a model has no such host, the check throws with "answered 404" instead
of using another one. Convex marks the models that have one with "ZDR" in
[its list](https://docs.convex.dev/ai-gateway/models).

## Writing a rule

- **Say what is true of bad content**, such as "Shows a weapon". A high score
  means that the sentence is true, and that is what `review` and `block` look
  at.
- **Ask one thing per rule.** You see which one matched in `reasons`, and
  several rules still make one request.
- **Do not rely on it alone.** Text inside a photo or a message can try to talk
  the model out of an answer.

## A model that Convex does not host

Several companies offer the same API themselves, and
[OpenRouter](https://openrouter.ai/docs/guides/community/multimodal-decisions)
has most of these models. Call one from a `custom()` model. `shrink` gives it
the same small copy:

```ts
// convex/decide.ts
import { customModelArgs, customModelReturns } from "convex-image-moderation";
import { Base64 } from "convex/values";
import { internalAction } from "./_generated/server";

const RULES = { weapon: "Shows or offers a gun, a knife or ammunition." };

export const score = internalAction({
  args: customModelArgs,
  returns: customModelReturns,
  handler: async (_ctx, { text, image }) => {
    const state: unknown[] = text ? [text] : [];
    if (image) {
      const data = Base64.fromByteArray(new Uint8Array(image));
      const url = `data:image/jpeg;base64,${data}`;
      state.push({ type: "image_url", image_url: { url } });
    }
    const response = await fetch("https://openrouter.ai/api/v1/decisions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "cloudflare/clef-flash",
        state,
        questions: Object.fromEntries(
          Object.entries(RULES).map(([name, instructions]) => [
            name,
            { type: "noul", instructions },
          ]),
        ),
      }),
    });
    if (!response.ok) throw new Error(`Answered ${response.status}`);
    const { answers } = await response.json();
    return Object.fromEntries(
      Object.keys(RULES).map((name) => [name, answers[name].noul]),
    );
  },
});
```

```ts
listing: {
  models: [
    quick(),
    custom(internal.decide.score, {
      reads: ["text", "image"],
      shrink: true,
      review: { weapon: 0.5 },
      block: { weapon: 0.9 },
    }),
  ],
},
```

If it throws, the content goes to review. If it leaves out a score that has a
limit, `check` throws, because that is a mistake in the code. We ran this code
against the Convex gateway, which has the same format, and not with an
OpenRouter key.
