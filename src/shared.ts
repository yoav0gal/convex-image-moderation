import { v, type Infer } from "convex/values";

/** The largest image file a model will read. */
export const MAX_IMAGE_BYTES = 10_000_000;
/** The longest text a model will read. */
export const MAX_TEXT_LENGTH = 100_000;

export const vDecision = v.union(
  v.literal("allow"),
  v.literal("review"),
  v.literal("block"),
);
export type Decision = Infer<typeof vDecision>;

export const vError = v.union(
  /** Not a JPEG, PNG or WebP, or longer than about 7:1. */
  v.literal("unsupported"),
  v.literal("corrupt"),
  /** Only the first frame could be checked, so none is. */
  v.literal("animated"),
  v.literal("too_large"),
  /** The stored file no longer exists. */
  v.literal("missing"),
  /** A model did not answer. */
  v.literal("unavailable"),
);
export type ModerationError = Infer<typeof vError>;

const outcome = {
  decision: vDecision,
  /** Every category a model scored, from 0 to 1. */
  scores: v.record(v.string(), v.number()),
  /** The categories behind a "review" or "block". */
  reasons: v.array(v.string()),
  /** Why the content could not be fully checked. The decision is never "allow". */
  error: v.optional(vError),
};
export const vOutcome = v.object(outcome);
export type Outcome = Infer<typeof vOutcome>;

/** The decision about content that could not be checked. */
export function held(error: ModerationError): Outcome {
  return { decision: "review", scores: {}, reasons: [], error };
}

export const vSource = v.union(
  v.literal("model"),
  v.literal("report"),
  v.literal("human"),
);
export type Source = Infer<typeof vSource>;

/** Arguments every `onDecision` mutation receives. */
export const decisionArgs = {
  policy: v.string(),
  id: v.string(),
  source: vSource,
  ...outcome,
};
export const vDecisionArgs = v.object(decisionArgs);
export type DecisionArgs = Infer<typeof vDecisionArgs>;

/** Arguments every `custom` model action receives. */
export const customModelArgs = {
  text: v.optional(v.string()),
  image: v.optional(v.bytes()),
};
export const vScores = v.record(v.string(), v.number());
/** What it returns: scores from 0 to 1, or null for a file it cannot read. */
export const customModelReturns = v.union(vScores, v.null());

/** What a model says about content before any limits apply. */
export type Scored =
  | { scores: Record<string, number>; flagged?: string[] }
  | { error: ModerationError };

/** What a built-in model answers. */
export const vBuiltIn = v.union(
  v.object({ scores: vScores }),
  v.object({ error: vError }),
);

/** What is left of a photo after `shrink.ts`: a small JPEG, or why there is none. */
export const vCopy = v.union(
  v.object({ image: v.bytes() }),
  v.object({ error: vError }),
);
export type Copy = Infer<typeof vCopy>;

const vKind = v.union(v.literal("text"), v.literal("image"));
export type Kind = Infer<typeof vKind>;

const vLimits = v.optional(v.record(v.string(), v.number()));
const limits = { review: vLimits, block: vLimits };
export const vModel = v.union(
  v.object({ type: v.literal("nsfw"), ...limits }),
  v.object({ type: v.literal("quick"), ...limits }),
  v.object({
    type: v.literal("words"),
    words: v.array(v.string()),
    ...limits,
  }),
  v.object({
    type: v.literal("rules"),
    model: v.string(),
    rules: v.record(v.string(), v.string()),
    reads: v.array(vKind),
    ...limits,
  }),
  v.object({
    type: v.literal("openai"),
    model: v.string(),
    reads: v.array(vKind),
    ...limits,
  }),
  v.object({
    type: v.literal("custom"),
    handle: v.string(),
    reads: v.array(vKind),
    shrink: v.optional(v.boolean()),
    ...limits,
  }),
);
export type Model = Infer<typeof vModel>;
