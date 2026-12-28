import { v } from "convex/values";
import { vBuiltIn } from "../shared.js";
import { internalAction } from "./_generated/server.js";
import { run } from "./engine.js";
import engine from "./quick.wasm";

/** Runs the small model, in its own action for the same reasons as `nsfw.ts`. */
export const score = internalAction({
  args: { image: v.bytes() },
  returns: vBuiltIn,
  handler: async (_ctx, { image }) => run(engine, image, ["explicit", "gore"]),
});
