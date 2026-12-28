import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  posts: defineTable({
    author: v.string(),
    text: v.string(),
    image: v.optional(v.id("_storage")),
    /** Whether moderation allowed it, as far as `onDecision` knows. For finding posts fast. */
    visible: v.boolean(),
  })
    .index("by_visible", ["visible"])
    .index("by_author", ["author"]),
});
