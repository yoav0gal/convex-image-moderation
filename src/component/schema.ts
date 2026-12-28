import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { vDecision, vModel, vOutcome, vSource } from "../shared.js";

export default defineSchema({
  items: defineTable({
    policy: v.string(),
    /** The app's own ID for the content. */
    key: v.string(),
    ...vOutcome.fields,
    /** "unknown" is for content that was reported but never submitted. */
    decision: v.union(v.literal("pending"), v.literal("unknown"), vDecision),
    source: vSource,
    by: v.optional(v.string()),
    note: v.optional(v.string()),
    /** Reports since the content was submitted or a person last decided. */
    reports: v.number(),
    /** How often a person has decided, so an old verdict cannot be replayed. */
    verdicts: v.number(),
    /** The next try at telling the app, after its `onDecision` threw. */
    retry: v.optional(v.id("_scheduled_functions")),
    /** What is being checked. Deleted as soon as there is a decision. */
    job: v.optional(
      v.object({
        workId: v.string(),
        models: v.array(vModel),
        text: v.optional(v.string()),
        imageUrl: v.optional(v.string()),
        reviewAfterReports: v.number(),
        onDecision: v.optional(v.string()),
      }),
    ),
  })
    .index("by_policy_key", ["policy", "key"])
    .index("by_decision_policy", ["decision", "policy"]),

  reports: defineTable({
    itemId: v.id("items"),
    by: v.string(),
    reason: v.optional(v.string()),
  })
    // Sorts by time, which the queue needs to show the newest reports.
    // eslint-disable-next-line @convex-dev/no-duplicate-indexes
    .index("by_item", ["itemId"])
    .index("by_item_by", ["itemId", "by"]),
});
