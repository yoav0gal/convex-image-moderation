import {
  createFunctionHandle,
  type FunctionReference,
  type FunctionVisibility,
  type GenericActionCtx,
  type GenericDataModel,
  type GenericMutationCtx,
  type GenericQueryCtx,
  type PaginationOptions,
} from "convex/server";
import type { GenericId } from "convex/values";
import type { ComponentApi } from "../component/_generated/component.js";
import {
  held,
  MAX_IMAGE_BYTES,
  MAX_TEXT_LENGTH,
  type DecisionArgs,
  type Kind,
  type Model,
  type Outcome,
} from "../shared.js";
import { needle } from "../words.js";

export {
  customModelArgs,
  customModelReturns,
  decisionArgs,
  vDecision,
} from "../shared.js";
export type { Decision, ModerationError, Outcome, Source } from "../shared.js";
export { hasWord } from "../words.js";
export type { ComponentApi };

type QueryCtx = Pick<GenericQueryCtx<GenericDataModel>, "runQuery">;
type MutationCtx = Pick<
  GenericMutationCtx<GenericDataModel>,
  "runMutation" | "storage"
>;
type ActionCtx = Pick<
  GenericActionCtx<GenericDataModel>,
  "runAction" | "storage"
>;

type StorageId = GenericId<"_storage">;
type CustomModel = FunctionReference<
  "action",
  FunctionVisibility,
  { text?: string; image?: ArrayBuffer },
  Record<string, number> | null
>;
type OnDecision = FunctionReference<
  "mutation",
  FunctionVisibility,
  DecisionArgs,
  unknown
>;

/** One score from 0 to 1 that sends content to review, and one that blocks it. */
export type Limits = { review?: number; block?: number };
/** The same, for models that score several categories. */
export type CategoryLimits = {
  review?: Record<string, number>;
  block?: Record<string, number>;
};

type ModelSpec = { reads: Kind[]; resolve: () => Promise<Model> };

/**
 * Scores nudity and sexual content in images with a model that runs inside your
 * own deployment. Nothing is sent anywhere, and there is nothing to set up.
 */
export function nsfw({ review = 0.5, block = 0.85 }: Limits = {}): ModelSpec {
  const limits = checked({ review: { nsfw: review }, block: { nsfw: block } });
  return spec(["image"], async () => ({
    type: "nsfw",
    ...limits,
  }));
}

/** Limits for the two categories of `quick()`. */
export type QuickLimits = {
  review?: { explicit?: number; gore?: number };
  block?: { explicit?: number; gore?: number };
};

/**
 * Scores images for `explicit` content and `gore`, with a small model that also runs
 * inside your own deployment. The model takes a quarter of the time of `nsfw()`, and
 * lets most artistic nudity pass.
 */
export function quick({ review, block }: QuickLimits = {}): ModelSpec {
  for (const name of Object.keys({ ...review, ...block })) {
    if (name !== "explicit" && name !== "gore")
      throw new Error(`quick() scores "explicit" and "gore", not "${name}"`);
  }
  const limits = checked({
    review: { explicit: 0.5, gore: 0.3, ...review },
    block: { explicit: 0.85, gore: 0.85, ...block },
  });
  return spec(["image"], async () => ({ type: "quick", ...limits }));
}

/**
 * Looks for words and phrases from a list of yours in text, inside your own
 * deployment. Capitals, accents and punctuation do not matter, and "ass" is not
 * found in "class". It blocks, or sends to review with `{ decision: "review" }`.
 */
export function words(
  list: readonly string[],
  { decision = "block" }: { decision?: "review" | "block" } = {},
): ModelSpec {
  const blank = list.find((word) => !needle(word).trim());
  if (!list.length || blank !== undefined)
    throw new Error("words() needs words, and each needs a letter or a symbol");
  if (list.length > 8192)
    throw new Error("words() takes up to 8192 words. Use it twice for more");
  return spec(["text"], async () => ({
    type: "words",
    words: [...list],
    [decision]: { words: 1 },
  }));
}

/**
 * Checks text, photos or both against rules you write as plain sentences. `model` is
 * any decision model on the Convex AI Gateway, which is asked to use only hosts with a
 * zero-data-retention policy. Photos go there as small copies without metadata. It
 * needs a paid Convex plan but no key.
 */
export function rules(
  rules: Record<string, string>,
  {
    reads,
    review = 0.5,
    block = 0.9,
    model = "typesafe/jev-1.14",
  }: Limits & { reads: Kind[]; model?: string },
): ModelSpec {
  const each = (limit: number) =>
    Object.fromEntries(Object.keys(rules).map((name) => [name, limit]));
  const limits = checked({ review: each(review), block: each(block) });
  return spec(reads, async () => ({
    type: "rules",
    model,
    rules,
    reads,
    ...limits,
  }));
}

/**
 * What the App Store and Google Play do not want in content from users, as rules for
 * `rules()`. Add your own, or leave some out: `rules({ ...storeRules, spam: "…" })`.
 * This is our reading of their policies in December 2026, not a promise of approval.
 */
export const storeRules = {
  sexual:
    "Shows or describes sexual acts or nudity meant to arouse, or offers sexual services.",
  violence:
    "Shows gore or graphic real violence, or threatens or encourages violence.",
  hate: "Demeans people for their race, religion, origin, gender, sexuality or disability, or shows a hate symbol.",
  extremism: "Praises or recruits for a terrorist or violent extremist group.",
  selfHarm: "Encourages suicide, self-harm or an eating disorder.",
  harassment: "Threatens, bullies or humiliates a specific person.",
  illegalSales:
    "Sells or arranges to sell drugs, cannabis, tobacco, vapes, guns, ammunition or explosives.",
};

/**
 * Checks text and images with OpenAI's free moderation endpoint. Without limits
 * it blocks whatever OpenAI flags; with limits, only the categories you name count.
 */
export function openai({
  model = "omni-moderation-latest",
  reads = ["text", "image"],
  ...given
}: CategoryLimits & { model?: string; reads?: Kind[] } = {}): ModelSpec {
  const limits = given.review || given.block ? checked(given) : {};
  return spec(reads, async () => ({
    type: "openai",
    model,
    reads,
    ...limits,
  }));
}

/**
 * Scores content with an action of your own that returns `{ category: 0..1 }`,
 * or null for a file it cannot read, which goes to review. `reads` says what it
 * looks at, so content it ignores cannot pass unchecked. It gets a JPEG of about
 * 1024 pixels without metadata, or the original file with `shrink: false`.
 */
export function custom(
  action: CustomModel,
  {
    reads,
    shrink = true,
    ...limits
  }: CategoryLimits & { reads: Kind[]; shrink?: boolean },
): ModelSpec {
  checked(limits);
  return spec(reads, async () => ({
    type: "custom",
    handle: await createFunctionHandle(action),
    reads,
    shrink,
    ...limits,
  }));
}

function spec(reads: Kind[], resolve: () => Promise<Model>): ModelSpec {
  if (!reads.length)
    throw new Error("A model has to read text, images or both");
  return { reads, resolve };
}

/** Fails when the app is deployed, rather than letting everything through later. */
function checked(limits: CategoryLimits): CategoryLimits {
  const values = [limits.review, limits.block].flatMap((group) =>
    Object.values(group ?? {}),
  );
  if (!values.length) {
    throw new Error("A moderation model without limits would allow everything");
  }
  for (const limit of values) {
    if (!(limit >= 0 && limit <= 1)) {
      throw new Error(`Moderation limits go from 0 to 1, not ${limit}`);
    }
  }
  return limits;
}

export type Policy = {
  /** The built-in ones run first and together, then the others in order until one blocks. */
  models: ModelSpec[];
  /** Called with every decision about a submitted item, in the same transaction. */
  onDecision?: OnDecision;
  /** How many different people must report an item to send it to review. Default 1. */
  reviewAfterReports?: number;
};

export class Moderation<Name extends string = string> {
  constructor(
    public component: ComponentApi,
    public options: {
      policies: Record<Name, Policy>;
      /** How many submitted items to check at once. Default 4. */
      maxParallelism?: number;
    },
  ) {}

  /**
   * Checks content now and returns the decision. Stores nothing.
   *
   * Content that could not be checked comes back as "review" with an `error`,
   * so treating everything except "allow" as hidden is always safe.
   */
  async check(
    ctx: ActionCtx,
    policy: Name,
    content: { text?: string; image?: StorageId | Blob | ArrayBuffer },
  ): Promise<Outcome> {
    const { models } = await this.#prepare(policy, content);
    let image: ArrayBuffer | undefined;
    if (content.image !== undefined) {
      const file =
        typeof content.image === "string"
          ? await ctx.storage.get(content.image)
          : content.image;
      if (!file) return held("missing");
      const size = file instanceof ArrayBuffer ? file.byteLength : file.size;
      if (size > MAX_IMAGE_BYTES) return held("too_large");
      image = file instanceof ArrayBuffer ? file : await file.arrayBuffer();
    }
    return await ctx.runAction(this.component.check.now, {
      models,
      text: content.text,
      image,
    });
  }

  /**
   * Checks content in the background, with retries, once this mutation commits.
   * Submitting the same `id` again replaces the old content and its decision.
   */
  async submit(
    ctx: MutationCtx,
    policy: Name,
    id: string,
    content: { text?: string; image?: StorageId },
  ): Promise<void> {
    const prepared = await this.#prepare(policy, content);
    let imageUrl: string | undefined;
    if (content.image !== undefined) {
      const url = await ctx.storage.getUrl(content.image);
      if (!url) throw new Error(`No stored file ${content.image}`);
      imageUrl = url;
    }
    await ctx.runMutation(this.component.items.submit, {
      policy,
      id,
      ...prepared,
      text: content.text,
      imageUrl,
      maxParallelism: this.options.maxParallelism ?? 4,
    });
  }

  /** The current decision about an item, or null if there is none. Safe to show its author. */
  async get(ctx: QueryCtx, policy: Name, id: string) {
    return await ctx.runQuery(this.component.items.get, { policy, id });
  }

  /** Items by decision, with who reported them and why. For moderators only. */
  async list(
    ctx: QueryCtx,
    {
      decision = "review",
      ...args
    }: {
      paginationOpts: PaginationOptions;
      decision?: "pending" | "allow" | "review" | "block";
      policy?: Name;
    },
  ) {
    return await ctx.runQuery(this.component.items.list, { decision, ...args });
  }

  /**
   * Records a person's decision, which replaces the model's. `version` comes from
   * `list` or `get`, and says which content they looked at. If it has changed or
   * was removed since, this throws and decides nothing.
   */
  async resolve(
    ctx: MutationCtx,
    policy: Name,
    id: string,
    verdict: {
      version: string;
      decision: "allow" | "block";
      by?: string;
      note?: string;
    },
  ): Promise<void> {
    const { onDecision } = await this.#handlers(policy);
    await ctx.runMutation(this.component.items.resolve, {
      policy,
      id,
      ...verdict,
      onDecision,
    });
  }

  /**
   * Counts one person's report. Enough of them send an allowed item to review.
   * Content that was never submitted can be reported too.
   */
  async report(
    ctx: MutationCtx,
    policy: Name,
    id: string,
    report: { by: string; reason?: string },
  ): Promise<void> {
    await ctx.runMutation(this.component.items.report, {
      policy,
      id,
      ...report,
      ...(await this.#handlers(policy)),
    });
  }

  /** Forgets an item and its reports. Call it when the content is deleted. */
  async remove(ctx: MutationCtx, policy: Name, id: string): Promise<void> {
    await ctx.runMutation(this.component.items.remove, { policy, id });
  }

  #policy(name: Name): Policy {
    const policy = this.options.policies[name];
    if (!policy) throw new Error(`No moderation policy named "${name}"`);
    return policy;
  }

  async #handlers(name: Name) {
    const { onDecision, reviewAfterReports = 1 } = this.#policy(name);
    if (!(reviewAfterReports >= 1)) {
      throw new Error("reviewAfterReports must be at least 1");
    }
    return {
      reviewAfterReports,
      onDecision: onDecision && (await createFunctionHandle(onDecision)),
    };
  }

  async #prepare(name: Name, content: { text?: string; image?: unknown }) {
    const kinds = (["text", "image"] as const).filter(
      (kind) => content[kind] !== undefined,
    );
    const models = this.#policy(name).models.filter((model) =>
      kinds.some((kind) => model.reads.includes(kind)),
    );
    // Content no model reads would pass as "allow", so refuse it instead.
    for (const kind of kinds) {
      if (!models.some((model) => model.reads.includes(kind))) {
        throw new Error(`No model in the "${name}" policy reads ${kind}`);
      }
    }
    if (!kinds.length) {
      throw new Error("Nothing to moderate: pass text, an image, or both");
    }
    if (content.text !== undefined && content.text.length > MAX_TEXT_LENGTH) {
      throw new Error(`Text can have up to ${MAX_TEXT_LENGTH} characters`);
    }
    return {
      models: await Promise.all(models.map((model) => model.resolve())),
      ...(await this.#handlers(name)),
    };
  }
}
