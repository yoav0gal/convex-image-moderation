import {
  custom,
  Moderation,
  nsfw,
  quick,
  words,
} from "convex-image-moderation";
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
          // A real app brings a longer list, such as the `naughty-words` package.
          words(["jerk", "go to hell"]),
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
