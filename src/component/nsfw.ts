import { v } from "convex/values";
import { vError, vScores, type Scored } from "../shared.js";
import { internalAction } from "./_generated/server.js";
import engine from "./engine.wasm";

interface Engine {
  memory: WebAssembly.Memory;
  alloc(length: number): number;
  /** Returns 0 for a score, or the number of an error in `ERRORS`. */
  score(pointer: number, length: number): number;
  result(): number;
}

const ERRORS = ["unsupported", "corrupt", "too_large", "animated"] as const;

/**
 * Runs the built-in model. It has its own action so only image checks load the
 * engine, and so running out of memory here cannot take the caller down too.
 */
export const score = internalAction({
  args: { image: v.bytes() },
  returns: v.union(v.object({ scores: vScores }), v.object({ error: vError })),
  handler: async (_ctx, { image }): Promise<Scored> => {
    // A fresh instance per image: nothing carries over and nothing needs freeing.
    const { exports } = new WebAssembly.Instance(engine);
    const { memory, alloc, score, result } = exports as unknown as Engine;
    try {
      const pointer = alloc(image.byteLength);
      new Uint8Array(memory.buffer).set(new Uint8Array(image), pointer);
      const code = score(pointer, image.byteLength);
      if (code !== 0) return { error: ERRORS[code - 1] };
      return { scores: { nsfw: result() } };
    } catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError)) throw error;
      // The engine traps when an image needs more memory than it may use.
      console.warn(`The engine stopped: ${error.message}`);
      return { error: "too_large" };
    }
  },
});
