import { custom, Moderation, nsfw, quick } from "convex-image-moderation";
import { components, internal } from "./_generated/api.js";

// The type is written out because `onDecision` points back into this app's own API.
export const moderation: Moderation<"post"> = new Moderation(
  components.moderation,
  {
    policies: {
      post: {
        models: [
          quick(),
          nsfw(),
          custom(internal.contactInfo.score, {
            reads: ["text"],
            review: { contactInfo: 1 },
          }),
        ],
        onDecision: internal.posts.onDecision,
      },
    },
  },
);
