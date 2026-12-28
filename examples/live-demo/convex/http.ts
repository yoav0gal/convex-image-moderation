import { DAY, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { httpRouter } from "convex/server";
import { Moderation, nsfw, quick } from "convex-image-moderation";
import { components } from "./_generated/api";
import { httpAction } from "./_generated/server";

const MAX_BYTES = 10_000_000;

const moderation = new Moderation(components.moderation, {
  policies: { photo: { models: [quick(), nsfw()] } },
});

// For everybody together, because anybody can open this page.
const limits = new RateLimiter(components.rateLimiter, {
  minute: { kind: "token bucket", rate: 60, period: MINUTE },
  day: { kind: "fixed window", rate: 3000, period: DAY },
});

const http = httpRouter();

/** Checks the photo in the body. It is never stored, and nobody else sees it. */
http.route({
  path: "/check",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    if (Number(request.headers.get("Content-Length")) > MAX_BYTES)
      return Response.json({ problem: "Pick a photo under 10 MB." });
    for (const name of ["minute", "day"] as const) {
      const { ok } = await limits.limit(ctx, name);
      if (!ok)
        return Response.json({
          problem: "Many people are trying this right now. Try again later.",
        });
    }
    const start = Date.now();
    const outcome = await moderation.check(ctx, "photo", {
      image: await request.arrayBuffer(),
    });
    return Response.json({ ...outcome, ms: Date.now() - start });
  }),
});

export default http;
