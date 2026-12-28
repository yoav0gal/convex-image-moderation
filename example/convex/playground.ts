import { Moderation, nsfw, quick, rules } from "convex-image-moderation";
import { ConvexError, v } from "convex/values";
import { components } from "./_generated/api.js";
import { action } from "./_generated/server.js";

/** Tries one model on one photo or message. A real app keeps its rules in its policies. */
export const check = action({
  args: {
    model: v.string(),
    rule: v.string(),
    text: v.optional(v.string()),
    image: v.optional(v.bytes()),
  },
  handler: async (ctx, { model, rule, ...content }) => {
    const playground = new Moderation(components.moderation, {
      policies: { play: { models: pick(model, rule) } },
    });
    const start = Date.now();
    const outcome = await playground.check(ctx, "play", content);
    return { ...outcome, ms: Date.now() - start };
  },
});

function pick(model: string, rule: string) {
  if (model === "quick() and nsfw()") return [quick(), nsfw()];
  if (model === "quick()") return [quick()];
  if (model === "nsfw()") return [nsfw()];
  // Anybody who can open the demo could spend the gateway credit of its owner.
  if (process.env.DECISION_MODELS !== "on") {
    throw new ConvexError(
      "Decision models cost money, so they are off. Turn them on with `npx convex env set DECISION_MODELS on`.",
    );
  }
  return [rules({ rule }, { model, reads: ["text", "image"] })];
}
