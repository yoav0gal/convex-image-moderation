import { custom, Moderation, nsfw } from "convex-moderation";
import { components, internal } from "./_generated/api.js";

// The type is written out because `onDecision` points back into this app's own API.
export const moderation: Moderation<"post"> = new Moderation(
  components.moderation,
  {
    policies: {
      post: {
        models: [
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
