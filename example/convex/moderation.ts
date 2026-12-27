import { custom, Moderation, nsfw, rules } from "convex-moderation";
import { components, internal } from "./_generated/api.js";

// The type is written out because `onDecision` points back into this app's own API.
export const moderation: Moderation<"post" | "message"> = new Moderation(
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
      message: {
        models: [
          rules({
            contactInfo:
              "Shares a phone number, email address or social media handle.",
            scam: "Tries to get someone to pay or invest outside this app.",
            harassment: "Insults, threatens or demeans a person or a group.",
          }),
        ],
      },
    },
  },
);
