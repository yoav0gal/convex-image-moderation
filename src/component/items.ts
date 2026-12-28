import { vOnCompleteArgs, Workpool, type WorkId } from "@convex-dev/workpool";
import {
  paginationOptsValidator,
  paginationResultValidator,
  type FunctionHandle,
} from "convex/server";
import { ConvexError, v } from "convex/values";
import {
  held,
  vDecision,
  vModel,
  vOutcome,
  vSource,
  type DecisionArgs,
  type Outcome,
  type Source,
} from "../shared.js";
import { components, internal } from "./_generated/api.js";
import type { Doc, Id } from "./_generated/dataModel.js";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server.js";

const PURGE_BATCH = 200;
const KEPT_REPORTS = 200;
const SHOWN_REPORTS = 10;
const MAX_REASON_LENGTH = 1000;
const MAX_REPORTER_LENGTH = 200;
/** Each wait is four times the one before, so nine of them last about a day. */
const CALLBACK_RETRIES = 9;

const vStatus = v.union(v.literal("pending"), vDecision);
const ref = { policy: v.string(), id: v.string() };
type Ref = { policy: string; id: string };

const vStanding = v.object({
  ...vOutcome.fields,
  decision: vStatus,
  source: vSource,
  /** Changes when the content is submitted again or a person decides. */
  version: v.string(),
});

const vListed = v.object({
  ...ref,
  ...vStanding.fields,
  by: v.optional(v.string()),
  note: v.optional(v.string()),
  reportCount: v.number(),
  reports: v.array(
    v.object({
      by: v.string(),
      reason: v.optional(v.string()),
      at: v.number(),
    }),
  ),
});

function find(ctx: QueryCtx, { policy, id }: Ref) {
  return ctx.db
    .query("items")
    .withIndex("by_policy_key", (q) => q.eq("policy", policy).eq("key", id))
    .unique();
}

function versionOf(item: Doc<"items">) {
  return `${item._id}:${item.verdicts}`;
}

async function create(
  ctx: MutationCtx,
  { policy, id }: Ref,
  decision: "pending" | "unknown",
) {
  const itemId = await ctx.db.insert("items", {
    policy,
    key: id,
    decision,
    scores: {},
    reasons: [],
    source: "model",
    reports: 0,
    verdicts: 0,
  });
  return (await ctx.db.get("items", itemId))!;
}

/** Stops a check in flight. `complete` ignores one that finishes anyway. */
async function cancel(ctx: MutationCtx, item: Doc<"items">) {
  if (item.job) {
    const pool = new Workpool(components.workpool, {});
    await pool.cancel(ctx, item.job.workId as WorkId);
  }
}

/** Saves a decision and tells the app in the same transaction. */
async function settle(
  ctx: MutationCtx,
  item: Doc<"items">,
  decided: Outcome & { source: Source; by?: string; note?: string },
  onDecision: string | undefined,
) {
  const { policy, key, reports, verdicts, retry } = item;
  // The app is about to hear something newer.
  if (retry) await ctx.scheduler.cancel(retry);
  await ctx.db.replace("items", item._id, {
    policy,
    key,
    reports,
    verdicts,
    ...decided,
  });
  if (!onDecision) return;
  const { by: _by, note: _note, ...told } = decided;
  await tell(ctx, item._id, onDecision, { policy, id: key, ...told }, 0);
}

/** Calls `onDecision`, and tries again later if it throws. */
async function tell(
  ctx: MutationCtx,
  itemId: Id<"items">,
  onDecision: string,
  decision: DecisionArgs,
  retries: number,
) {
  try {
    const handle = onDecision as FunctionHandle<"mutation", DecisionArgs>;
    await ctx.runMutation(handle, decision);
  } catch (error) {
    // The app's writes roll back; the decision must not go with them.
    const last = retries === CALLBACK_RETRIES;
    console.error(
      `onDecision failed for ${decision.policy} "${decision.id}", ${last ? "and will not be tried again" : "will try again"}`,
      error,
    );
    if (last) return;
    const retry = await ctx.scheduler.runAfter(
      1000 * 4 ** retries,
      internal.items.retell,
      { itemId, onDecision, retries: retries + 1 },
    );
    await ctx.db.patch("items", itemId, { retry });
  }
}

async function purgeReports(ctx: MutationCtx, itemId: Id<"items">) {
  const batch = await ctx.db
    .query("reports")
    .withIndex("by_item", (q) => q.eq("itemId", itemId))
    .take(PURGE_BATCH);
  for (const report of batch) await ctx.db.delete("reports", report._id);
  if (batch.length === PURGE_BATCH) {
    await ctx.scheduler.runAfter(0, internal.items.purge, { itemId });
  }
}

/** Forgets an item, its reports, and any check in flight. */
async function forget(ctx: MutationCtx, item: Doc<"items">) {
  await cancel(ctx, item);
  if (item.retry) await ctx.scheduler.cancel(item.retry);
  await ctx.db.delete("items", item._id);
  await purgeReports(ctx, item._id);
}

/** Moves reports nobody has answered, so that an edit cannot get rid of them. */
async function keepReports(
  ctx: MutationCtx,
  { _id, reports }: Doc<"items">,
  itemId: Id<"items">,
) {
  const open = await ctx.db
    .query("reports")
    .withIndex("by_item", (q) => q.eq("itemId", _id))
    .order("desc")
    .take(Math.min(reports, KEPT_REPORTS));
  for (const { _id: report } of open)
    await ctx.db.patch("reports", report, { itemId });
  await ctx.db.patch("items", itemId, { reports });
}

export const submit = mutation({
  args: {
    ...ref,
    models: v.array(vModel),
    text: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
    reviewAfterReports: v.number(),
    onDecision: v.optional(v.string()),
    maxParallelism: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { policy, id, maxParallelism, ...job }) => {
    // New content starts over, so a result for the old content finds nothing to update.
    const old = await find(ctx, { policy, id });
    const { _id: itemId } = await create(ctx, { policy, id }, "pending");
    if (old) {
      await keepReports(ctx, old, itemId);
      await forget(ctx, old);
    }
    const pool = new Workpool(components.workpool, {
      maxParallelism,
      retryActionsByDefault: true,
      defaultRetryBehavior: { maxAttempts: 6, initialBackoffMs: 1000, base: 4 },
    });
    const workId = await pool.enqueueAction(
      ctx,
      internal.check.item,
      { itemId },
      { onComplete: internal.items.complete, context: { itemId } },
    );
    await ctx.db.patch("items", itemId, { job: { workId, ...job } });
    return null;
  },
});

export const job = internalQuery({
  args: { itemId: v.id("items") },
  returns: v.union(
    v.null(),
    v.object({
      models: v.array(vModel),
      text: v.optional(v.string()),
      imageUrl: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, { itemId }) => {
    const item = await ctx.db.get("items", itemId);
    if (!item?.job) return null;
    const { models, text, imageUrl } = item.job;
    return { models, text, imageUrl };
  },
});

export const complete = internalMutation({
  args: vOnCompleteArgs(v.object({ itemId: v.id("items") })),
  returns: v.null(),
  handler: async (ctx, { context, result }) => {
    const item = await ctx.db.get("items", context.itemId);
    if (!item?.job || result.kind === "canceled") return null;
    let outcome: Outcome;
    if (result.kind === "success") {
      outcome = result.returnValue as Outcome;
    } else {
      console.error(
        `Could not check ${item.policy} "${item.key}": ${result.error}`,
      );
      outcome = held("unavailable");
    }
    const reported =
      outcome.decision === "allow" &&
      item.reports >= item.job.reviewAfterReports;
    await settle(
      ctx,
      item,
      reported
        ? { ...outcome, decision: "review", source: "report" }
        : { ...outcome, source: "model" },
      item.job.onDecision,
    );
    return null;
  },
});

/** Tells the app the current decision, after it failed to take it earlier. */
export const retell = internalMutation({
  args: {
    itemId: v.id("items"),
    onDecision: v.string(),
    retries: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { itemId, onDecision, retries }) => {
    const item = await ctx.db.get("items", itemId);
    // Submitting again or removing deletes the item, so there is nothing to tell.
    if (!item || item.decision === "pending" || item.decision === "unknown")
      return null;
    await ctx.db.patch("items", itemId, { retry: undefined });
    const { policy, key: id, decision, source, scores, reasons, error } = item;
    await tell(
      ctx,
      itemId,
      onDecision,
      { policy, id, decision, source, scores, reasons, error },
      retries,
    );
    return null;
  },
});

export const get = query({
  args: ref,
  returns: v.union(vStanding, v.null()),
  handler: async (ctx, ref) => {
    const item = await find(ctx, ref);
    if (!item || item.decision === "unknown") return null;
    const { decision, scores, reasons, error, source } = item;
    return {
      version: versionOf(item),
      decision,
      scores,
      reasons,
      error,
      source,
    };
  },
});

export const list = query({
  args: {
    decision: vStatus,
    policy: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(vListed),
  handler: async (ctx, { decision, policy, paginationOpts }) => {
    const result = await ctx.db
      .query("items")
      .withIndex("by_decision_policy", (q) => {
        const decided = q.eq("decision", decision);
        return policy === undefined ? decided : decided.eq("policy", policy);
      })
      .paginate(paginationOpts);
    const page = await Promise.all(
      result.page.map(async (item) => {
        const {
          _id,
          _creationTime,
          key,
          job: _job,
          retry: _retry,
          reports,
          verdicts: _verdicts,
          ...rest
        } = item;
        const latest = await ctx.db
          .query("reports")
          .withIndex("by_item", (q) => q.eq("itemId", _id))
          .order("desc")
          // Older ones were already answered by a person's decision.
          .take(Math.min(reports, SHOWN_REPORTS));
        return {
          ...rest,
          decision,
          id: key,
          version: versionOf(item),
          reportCount: reports,
          reports: latest.map(({ by, reason, _creationTime: at }) => ({
            by,
            reason,
            at,
          })),
        };
      }),
    );
    return { ...result, page };
  },
});

export const resolve = mutation({
  args: {
    ...ref,
    version: v.string(),
    decision: v.union(v.literal("allow"), v.literal("block")),
    by: v.optional(v.string()),
    note: v.optional(v.string()),
    onDecision: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { policy, id, version, onDecision, ...verdict }) => {
    const item = await find(ctx, { policy, id });
    if (!item || versionOf(item) !== version) {
      throw new ConvexError(
        "The content changed, was removed or was decided on since it was reviewed",
      );
    }
    await cancel(ctx, item);
    const { scores, reasons } = item;
    await settle(
      ctx,
      // Only reports made after this decision may reopen it.
      { ...item, reports: 0, verdicts: item.verdicts + 1 },
      { scores, reasons, source: "human", ...verdict },
      onDecision,
    );
    return null;
  },
});

export const report = mutation({
  args: {
    ...ref,
    by: v.string(),
    reason: v.optional(v.string()),
    reviewAfterReports: v.number(),
    onDecision: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { policy, id, by, reason, ...rules }) => {
    if (by.length > MAX_REPORTER_LENGTH) {
      throw new ConvexError("The ID of the person reporting is too long");
    }
    const item =
      (await find(ctx, { policy, id })) ??
      (await create(ctx, { policy, id }, "unknown"));
    const { _id: itemId, decision, scores, reasons } = item;
    const repeated = await ctx.db
      .query("reports")
      .withIndex("by_item_by", (q) => q.eq("itemId", itemId).eq("by", by))
      .unique();
    if (repeated) return null;
    await ctx.db.insert("reports", {
      itemId,
      by,
      // Cut without leaving half an emoji, which Convex cannot store.
      reason: reason
        ?.slice(0, MAX_REASON_LENGTH)
        .replace(/[\ud800-\udbff]$/, ""),
    });
    const reports = item.reports + 1;
    // While a check runs, `complete` counts the reports.
    const open = decision === "allow" || decision === "unknown";
    if (open && reports >= rules.reviewAfterReports) {
      await settle(
        ctx,
        { ...item, reports },
        { decision: "review", scores, reasons, source: "report" },
        rules.onDecision,
      );
    } else {
      await ctx.db.patch("items", itemId, { reports });
    }
    return null;
  },
});

export const remove = mutation({
  args: ref,
  returns: v.null(),
  handler: async (ctx, ref) => {
    const item = await find(ctx, ref);
    if (item) await forget(ctx, item);
    return null;
  },
});

export const purge = internalMutation({
  args: { itemId: v.id("items") },
  returns: v.null(),
  handler: async (ctx, { itemId }) => {
    await purgeReports(ctx, itemId);
    return null;
  },
});
