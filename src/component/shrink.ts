import { v } from "convex/values";
import { vCopy } from "../shared.js";
import { internalAction } from "./_generated/server.js";
import { shrink } from "./engine.js";
import engine from "./shrink.wasm";

/** Makes the copy that models outside this deployment get to see. */
export const copy = internalAction({
  args: { image: v.bytes() },
  returns: vCopy,
  handler: async (_ctx, { image }) => shrink(engine, image),
});
