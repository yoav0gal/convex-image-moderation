import { custom, Moderation, nsfw } from "convex-image-moderation";
import { components, internal } from "./_generated/api";

export const moderation: Moderation<"photo"> = new Moderation(
  components.moderation,
  {
    policies: {
      photo: {
        models: [
          nsfw(),
          // Only runs if `nsfw()` did not block the photo already.
          custom(internal.detector.score, {
            reads: ["image"],
            // The original is fine here, because it stays in this deployment.
            shrink: false,
            review: { nsfw: 0.5 },
          }),
        ],
      },
    },
  },
);
