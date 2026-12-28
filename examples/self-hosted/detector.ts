import { customModelArgs, customModelReturns } from "convex-image-moderation";
import { internalAction } from "./_generated/server";

/** Sends the photo to your own server, and nowhere else. */
export const score = internalAction({
  args: customModelArgs,
  returns: customModelReturns,
  handler: async (_ctx, { image }) => {
    const response = await fetch(process.env.DETECTOR_URL!, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.DETECTOR_TOKEN}` },
      body: image,
      // A redirect could carry the photo to another server.
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    // The server could not read this file, so a person has to look at it.
    if (response.status === 415) return null;
    if (!response.ok) throw new Error(`Detector answered ${response.status}`);
    return await response.json();
  },
});
