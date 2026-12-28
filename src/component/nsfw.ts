import { v } from "convex/values";
import { vBuiltIn } from "../shared.js";
import { internalAction } from "./_generated/server.js";
import { run } from "./engine.js";
import engine from "./engine.wasm";

/**
 * Runs the thorough model. It has its own action so only image checks load the
 * engine, and so running out of memory here cannot take the caller down too.
 */
export const score = internalAction({
  args: { image: v.bytes() },
  returns: vBuiltIn,
  handler: async (_ctx, { image }) => run(engine, image, ["nsfw"]),
});
