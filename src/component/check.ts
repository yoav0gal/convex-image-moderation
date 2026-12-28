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
import { internal } from "./_generated/api.js";
import {
  action,
  env,
  internalAction,
  type ActionCtx,
} from "./_generated/server.js";

type Content = { text?: string; image?: ArrayBuffer };

const TIMEOUT_MS = 15_000;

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

/** Runs models in order and stops at the first "block". */
async function evaluate(
  ctx: ActionCtx,
  models: Model[],
  content: Content,
): Promise<Outcome> {
  const outcome: Outcome = { decision: "allow", scores: {}, reasons: [] };
  for (const model of models) {
    const scored = await run(ctx, model, content);
    if (!scored) continue;
    if ("error" in scored) {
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
    case "rules":
      if (!content.text) return null;
      return await decide(model.model, model.rules, content.text);
    case "openai":
      return await openai(model, only(content, model.reads));
    case "custom": {
      const handle = model.handle as FunctionHandle<
        "action",
        Content,
        Record<string, number> | null
      >;
      try {
        const scores = await ctx.runAction(handle, only(content, model.reads));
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

/** Asks a decision model for the probability that each rule holds. */
async function decide(
  model: string,
  rules: Record<string, string>,
  text: string,
): Promise<Scored> {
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
    state: { content: text },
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
    const type = mimeType(new Uint8Array(content.image));
    if (!type) return { error: "unsupported" };
    const data = Base64.fromByteArray(new Uint8Array(content.image));
    input.push({
      type: "image_url",
      image_url: { url: `data:${type};base64,${data}` },
    });
  }
  if (!input.length) return null;
  const { results } = await post<{
    results: {
      categories: Record<string, boolean>;
      category_scores: Record<string, number>;
      category_applied_input_types: Record<string, Kind[]>;
    }[];
  }>("https://api.openai.com/v1/moderations", key, { model, input });
  const [result] = results;
  const { categories, category_scores: scores } = result;
  // OpenAI scores some categories, like hate, as 0 for images without looking.
  const limited = Object.keys({ ...review, ...block });
  for (const { type } of input) {
    const kind = type === "text" ? "text" : "image";
    const reads = (name: string) =>
      result.category_applied_input_types[name]?.includes(kind);
    if (limited.length && !limited.some(reads)) {
      throw new ConvexError(
        `OpenAI does not check ${kind} for ${limited.join(", ")}`,
      );
    }
  }
  return {
    scores,
    flagged: Object.keys(categories).filter((name) => categories[name]),
  };
}

async function post<T>(url: string, token: string, body: object): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const { host } = new URL(url);
  if ([401, 403, 404].includes(response.status)) {
    throw new ConvexError(
      `${host} answered ${response.status}. Check the key and the model name.`,
    );
  }
  if (!response.ok) throw new Error(`${host} answered ${response.status}`);
  return (await response.json()) as T;
}

function mimeType(bytes: Uint8Array) {
  const starts = (text: string, at = 0) =>
    [...text].every((char, i) => bytes[at + i] === char.charCodeAt(0));
  if (starts("\xff\xd8\xff")) return "image/jpeg";
  if (starts("\x89PNG")) return "image/png";
  if (starts("RIFF") && starts("WEBP", 8)) return "image/webp";
  return null;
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
