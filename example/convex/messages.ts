import { v } from "convex/values";
import { action } from "./_generated/server.js";
import { moderation } from "./moderation.js";

/** Asks a decision model about each rule. Needs a paid Convex plan. */
export const check = action({
  args: { text: v.string() },
  handler: async (ctx, { text }) =>
    await moderation.check(ctx, "message", { text }),
});
