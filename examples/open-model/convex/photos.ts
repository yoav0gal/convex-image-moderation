import { v } from "convex/values";
import { action } from "./_generated/server";
import { moderation } from "./moderation";

export const check = action({
  args: { photo: v.bytes() },
  handler: async (ctx, { photo }) =>
    await moderation.check(ctx, "photo", { image: photo }),
});
