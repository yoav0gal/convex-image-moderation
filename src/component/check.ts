import { getServiceToken, type FunctionHandle } from "convex/server";
import { Base64, ConvexError, v } from "convex/values";
import { NonRetryableError } from "@convex-dev/workpool";
import {
  held,
  MAX_IMAGE_BYTES,
  vModel,
  vOutcome,
  type Decision,
  type Kind,
  type Model,
  type ModerationError,
  type Outcome,
  type Scored,
} from "../shared.js";
import { hasWord } from "../words.js";
import { internal } from "./_generated/api.js";
import {
  action,
  env,
  internalAction,
  type ActionCtx,
} from "./_generated/server.js";

type Content = { text?: string; image?: ArrayBuffer };

const TIMEOUT_MS = 15_000;
const BUILT_IN: Model["type"][] = ["nsfw", "quick", "words"];

/** Checks content right away and stores nothing. */
export const now = action({
  args: {
    models: v.array(vModel),
    text: v.optional(v.string()),
    image: v.optional(v.bytes()),
  },
  returns: vOutcome,
  handler: async (ctx, { models, ...content }) =>
    await evaluate(ctx, models, content),
});

/** Checks a submitted item. Throws when a retry could still get an answer. */
export const item = internalAction({
  args: { itemId: v.id("items") },
  returns: v.union(vOutcome, v.null()),
  handler: async (ctx, args): Promise<Outcome | null> => {
    const job = await ctx.runQuery(internal.items.job, args);
    if (!job) return null;
    const content: Content = { text: job.text };
    if (job.imageUrl) {
      const image = await download(job.imageUrl);
      if ("error" in image) return held(image.error);
      content.image = image.bytes;
    }
    const outcome = await evaluate(ctx, job.models, content).catch((error) => {
      // Wrong configuration will be just as wrong on the next attempt.
      if (error instanceof ConvexError)
        throw new NonRetryableError(error.message);
      throw error;
    });
    if (outcome.error === "unavailable" && outcome.decision !== "block") {
      throw new Error("A moderation model did not answer");
    }
    return outcome;
  },
});

/**
 * Runs the built-in models at once, and then the others in order until one blocks.
 * So nothing leaves the deployment that a built-in model would have blocked.
 */
async function evaluate(
  ctx: ActionCtx,
  models: Model[],
  content: Content,
): Promise<Outcome> {
  const outcome: Outcome = { decision: "allow", scores: {}, reasons: [] };
  const isBuiltIn = ({ type }: Model) => BUILT_IN.includes(type);
  const builtIn = models.filter(isBuiltIn);
  const others = models.filter((model) => !isBuiltIn(model));
  const early = await Promise.all(
    builtIn.map((model) => run(ctx, model, content)),
  );
  for (const [n, model] of [...builtIn, ...others].entries()) {
    const scored = n < early.length ? early[n] : await run(ctx, model, content);
    if (!scored) continue;
    if ("error" in scored) {
      // It is worth another try, even when another model never will be.
      if (scored.error === "unavailable") outcome.error = scored.error;
      outcome.error ??= scored.error;
      outcome.decision = "review";
      continue;
    }
    for (const [category, score] of Object.entries(scored.scores)) {
      const earlier = Object.hasOwn(outcome.scores, category);
      if (earlier && outcome.scores[category] > score) continue;
      outcome.scores[category] = score;
    }
    const { decision, reasons } = judge(model, scored);
    if (decision === "allow") continue;
    outcome.decision = decision;
    outcome.reasons = [...new Set([...outcome.reasons, ...reasons])];
    if (decision === "block") break;
  }
  return outcome;
}

function judge(
  model: Model,
  {
    scores,
    flagged = [],
  }: { scores: Record<string, number>; flagged?: string[] },
): { decision: Decision; reasons: string[] } {
  const over = (limits: Record<string, number> = {}) =>
    Object.keys(limits).filter((name) => scores[name] >= limits[name]);
  const blocked = model.review || model.block ? over(model.block) : flagged;
  if (blocked.length) return { decision: "block", reasons: blocked };
  const doubtful = over(model.review);
  return { decision: doubtful.length ? "review" : "allow", reasons: doubtful };
}

/** Runs one model. A failure, or a score that is missing, counts as no answer. */
async function run(
  ctx: ActionCtx,
  model: Model,
  content: Content,
): Promise<Scored | null> {
  try {
    const scored = await ask(ctx, model, content);
    if (scored && "scores" in scored) {
      const limited = Object.keys({ ...model.review, ...model.block });
      const missing = limited.filter(
        (name) => !Object.hasOwn(scored.scores, name),
      );
      if (missing.length) {
        throw new ConvexError(
          `The "${model.type}" model gave no score for ${missing.join(", ")}`,
        );
      }
      if (
        !Object.values(scored.scores).every(
          (s) => Number.isFinite(s) && s >= 0 && s <= 1,
        )
      ) {
        throw new Error("Scores go from 0 to 1");
      }
    }
    return scored;
  } catch (error) {
    if (error instanceof ConvexError) throw error;
    console.error(`Moderation model "${model.type}" failed`, error);
    return { error: "unavailable" };
  }
}

/** Returns null when the model does not read this kind of content. */
async function ask(
  ctx: ActionCtx,
  model: Model,
  content: Content,
): Promise<Scored | null> {
  switch (model.type) {
    case "nsfw":
      if (!content.image) return null;
      return await ctx.runAction(internal.nsfw.score, { image: content.image });
    case "quick":
      if (!content.image) return null;
      return await ctx.runAction(internal.quick.score, {
        image: content.image,
      });
    case "words":
      if (!content.text) return null;
      return {
        scores: { words: hasWord(content.text, model.words) ? 1 : 0 },
      };
    case "rules": {
      const small = await shrink(ctx, only(content, model.reads));
      return "error" in small ? small : await decide(model, small);
    }
    case "openai": {
      const small = await shrink(ctx, only(content, model.reads));
      return "error" in small ? small : await openai(model, small);
    }
    case "custom": {
      const handle = model.handle as FunctionHandle<
        "action",
        Content,
        Record<string, number> | null
      >;
      const read = only(content, model.reads);
      const sent = model.shrink ? await shrink(ctx, read) : read;
      if ("error" in sent) return sent;
      try {
        const scores = await ctx.runAction(handle, sent);
        return scores ? { scores } : { error: "unsupported" };
      } catch (error) {
        // Node.js actions take 5 MiB, so trying again would not help.
        if (/arguments size is too large/.test(String(error)))
          return { error: "too_large" };
        throw error;
      }
    }
  }
}

/** Leaves out what a model did not ask for, so it cannot leak there. */
function only({ text, image }: Content, reads: Kind[]): Content {
  return {
    ...(reads.includes("text") && { text }),
    ...(reads.includes("image") && { image }),
  };
}

/** Swaps the photo for a small JPEG that says nothing about where it was taken. */
async function shrink(
  ctx: ActionCtx,
  { text, image }: Content,
): Promise<Content | { error: ModerationError }> {
  if (!image) return { text };
  const copy = await ctx.runAction(internal.shrink.copy, { image });
  return "error" in copy ? copy : { text, ...copy };
}

function dataUrl(jpeg: ArrayBuffer) {
  return `data:image/jpeg;base64,${Base64.fromByteArray(new Uint8Array(jpeg))}`;
}

/** Asks a decision model for the probability that each rule holds. */
async function decide(
  { model, rules }: Extract<Model, { type: "rules" }>,
  { text, image }: Content,
): Promise<Scored | null> {
  if (!text && !image) return null;
  const token = await getServiceToken("ai-gateway").catch((error: Error) => {
    if (!/AiGateway(Disabled|Unavailable)|authenticated/.test(error.message))
      throw error;
    throw new ConvexError(
      "rules() uses the Convex AI Gateway, which this deployment cannot reach. It needs a paid Convex plan, and a login for local development.",
    );
  });
  const questions = Object.fromEntries(
    Object.entries(rules).map(([name, rule]) => [
      name,
      { type: "noul", instructions: rule },
    ]),
  );
  const { answers } = await post<{
    answers: Record<string, { noul: number }>;
  }>("https://ai-gateway.convex.dev/alpha/decisions", token, {
    model,
    state: [
      ...(text ? [text] : []),
      ...(image
        ? [{ type: "image_url", image_url: { url: dataUrl(image) } }]
        : []),
    ],
    questions,
    provider: { zdr: true, data_collection: "deny" },
  });
  return {
    scores: Object.fromEntries(
      Object.keys(rules).map((name) => [name, answers[name].noul]),
    ),
  };
}

async function openai(
  { model, review, block }: Extract<Model, { type: "openai" }>,
  content: Content,
): Promise<Scored | null> {
  const key = env.OPENAI_API_KEY;
  if (!key) {
    throw new ConvexError(
      "openai() needs OPENAI_API_KEY. Pass it to app.use(moderation, { env }) in convex.config.ts.",
    );
  }
  const input: { type: string; [field: string]: unknown }[] = [];
  if (content.text) input.push({ type: "text", text: content.text });
  if (content.image) {
    input.push({
      type: "image_url",
      image_url: { url: dataUrl(content.image) },
    });
  }
  if (!input.length) return null;
  const { results } = await post<{
    results: {
      flagged?: boolean;
      categories: Record<string, boolean>;
      category_scores: Record<string, number>;
      category_applied_input_types: Record<string, Kind[]>;
    }[];
  }>("https://api.openai.com/v1/moderations", key, { model, input });
  const [result] = results;
  const { categories, category_scores: scores } = result;
  // OpenAI scores some categories, like hate, as 0 for images without looking.
  const limited = Object.keys({ ...review, ...block });
  const flagged = Object.keys(categories).filter((name) => categories[name]);
  if (result.flagged && !flagged.length)
    throw new Error("OpenAI flagged it without a category");
  for (const { type } of input) {
    const kind = type === "text" ? "text" : "image";
    const reads = (name: string) =>
      result.category_applied_input_types[name]?.includes(kind);
    if (limited.length && !limited.some(reads)) {
      throw new ConvexError(
        `OpenAI does not check ${kind} for ${limited.join(", ")}`,
      );
    }
    const checked = Object.keys(categories).filter(reads);
    if (
      !checked.length ||
      !checked.every((name) => typeof categories[name] === "boolean")
    )
      throw new Error(`OpenAI did not check the ${kind}`);
  }
  return { scores, flagged };
}

async function post<T>(url: string, token: string, body: object): Promise<T> {
  const { host } = new URL(url);
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    // What it says can repeat the content, so only the status goes into logs.
    const message = `${host} answered ${response.status}`;
    if ([401, 403, 404].includes(response.status)) {
      throw new ConvexError(
        `${message}. Check the key and the model name. A gateway model also needs a host that keeps no data.`,
      );
    }
    throw new Error(message);
  }
  return (await response.json().catch(() => {
    throw new Error(`${host} did not send valid JSON`);
  })) as T;
}

async function download(
  url: string,
): Promise<{ bytes: ArrayBuffer } | { error: ModerationError }> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 404) return { error: "missing" };
  if (!response.ok)
    throw new Error(`Image download failed: ${response.status}`);
  if (Number(response.headers.get("Content-Length")) > MAX_IMAGE_BYTES) {
    await response.body?.cancel();
    return { error: "too_large" };
  }
  const bytes = await response.arrayBuffer();
  return bytes.byteLength > MAX_IMAGE_BYTES
    ? { error: "too_large" }
    : { bytes };
}
