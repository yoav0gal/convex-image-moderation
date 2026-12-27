import { vOnCompleteArgs, Workpool, type WorkId } from "@convex-dev/workpool";
import {
  paginationOptsValidator,
  paginationResultValidator,
  type FunctionHandle,
} from "convex/server";
import { v } from "convex/values";
import {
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
import { held } from "./check.js";

const PURGE_BATCH = 200;
const SHOWN_REPORTS = 10;

const vStatus = v.union(v.literal("pending"), vDecision);
const ref = { policy: v.string(), id: v.string() };
type Ref = { policy: string; id: string };

const vStanding = v.object({
  ...vOutcome.fields,
  decision: vStatus,
  source: vSource,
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

/** Stops a check in flight. `complete` ignores one that finishes anyway. */
async function cancel(ctx: MutationCtx, item: Doc<"items">) {
  if (item.job) {
    const pool = new Workpool(components.workpool, { logLevel: "WARN" });
    await pool.cancel(ctx, item.job.workId as WorkId);
  }
}

/** Saves a decision and tells the app in the same transaction. */
async function settle(
  ctx: MutationCtx,
  item: { _id?: Id<"items">; policy: string; key: string; reports: number },
  decided: Outcome & { source: Source; by?: string; note?: string },
  onDecision: string | undefined,
) {
  const { policy, key, reports } = item;
  const next = { policy, key, reports, ...decided };
  if (item._id) await ctx.db.replace("items", item._id, next);
  else await ctx.db.insert("items", next);
  if (!onDecision) return;
  const { by: _by, note: _note, ...told } = decided;
  try {
    const handle = onDecision as FunctionHandle<"mutation", DecisionArgs>;
    await ctx.runMutation(handle, { policy, id: key, ...told });
  } catch (error) {
    // The app's writes roll back; the decision must not go with them.
    console.error(`onDecision failed for ${policy} "${key}"`, error);
  }
}

async function purgeReports(ctx: MutationCtx, itemId: Id<"items">) {
  const batch = await ctx.db
    .query("reports")
    .withIndex("by_item_by", (q) => q.eq("itemId", itemId))
    .take(PURGE_BATCH);
  for (const report of batch) await ctx.db.delete("reports", report._id);
  if (batch.length === PURGE_BATCH) {
    await ctx.scheduler.runAfter(0, internal.items.purge, { itemId });
  }
}

/** Forgets an item, its reports, and any check in flight. */
async function forget(ctx: MutationCtx, ref: Ref) {
  const item = await find(ctx, ref);
  if (!item) return;
  await cancel(ctx, item);
  await ctx.db.delete("items", item._id);
  await purgeReports(ctx, item._id);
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
    await forget(ctx, { policy, id });
    const itemId = await ctx.db.insert("items", {
      policy,
      key: id,
      decision: "pending",
      scores: {},
      reasons: [],
      source: "model",
      reports: 0,
    });
    const pool = new Workpool(components.workpool, {
      maxParallelism,
      logLevel: "WARN",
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

export const get = query({
  args: ref,
  returns: v.union(vStanding, v.null()),
  handler: async (ctx, ref) => {
    const item = await find(ctx, ref);
    if (!item) return null;
    const { decision, scores, reasons, error, source } = item;
    return { decision, scores, reasons, error, source };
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
        const { _id, _creationTime, key, job: _job, reports, ...rest } = item;
        const latest = await ctx.db
          .query("reports")
          .withIndex("by_item_by", (q) => q.eq("itemId", _id))
          .take(SHOWN_REPORTS);
        return {
          ...rest,
          id: key,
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
    decision: v.union(v.literal("allow"), v.literal("block")),
    by: v.optional(v.string()),
    note: v.optional(v.string()),
    onDecision: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { policy, id, onDecision, ...verdict }) => {
    const item = await find(ctx, { policy, id });
    if (item) await cancel(ctx, item);
    await settle(
      ctx,
      // Only reports made after this decision may reopen it.
      { _id: item?._id, policy, key: id, reports: 0 },
      {
        scores: item?.scores ?? {},
        reasons: item?.reasons ?? [],
        source: "human",
        ...verdict,
      },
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
    let item = await find(ctx, { policy, id });
    if (!item) {
      const itemId = await ctx.db.insert("items", {
        policy,
        key: id,
        decision: "allow",
        scores: {},
        reasons: [],
        source: "report",
        reports: 0,
      });
      item = (await ctx.db.get("items", itemId))!;
    }
    const { _id: itemId } = item;
    const repeated = await ctx.db
      .query("reports")
      .withIndex("by_item_by", (q) => q.eq("itemId", itemId).eq("by", by))
      .unique();
    if (repeated) return null;
    await ctx.db.insert("reports", { itemId, by, reason });
    const reports = item.reports + 1;
    if (item.decision === "allow" && reports >= rules.reviewAfterReports) {
      const { scores, reasons } = item;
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
    await forget(ctx, ref);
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
