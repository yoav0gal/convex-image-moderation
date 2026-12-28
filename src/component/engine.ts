import type { Copy, ModerationError, Scored } from "../shared.js";

interface Memory {
  memory: WebAssembly.Memory;
  alloc(length: number): number;
}
/** These return 0 when there is an answer, or the number of an error in `ERRORS`. */
interface Scorer extends Memory {
  score(pointer: number, length: number): number;
  result(category: number): number;
}
interface Shrinker extends Memory {
  shrink(pointer: number, length: number): number;
  copy_start(): number;
  copy_length(): number;
}

const ERRORS: ModerationError[] = [
  "unsupported",
  "corrupt",
  "too_large",
  "animated",
];

/** Runs a built-in model, which gives one score for each of `categories`. */
export function run(
  engine: WebAssembly.Module,
  image: ArrayBuffer,
  categories: string[],
): Scored {
  return use<Scorer, Scored>(engine, image, "score", ({ result }) => ({
    scores: Object.fromEntries(categories.map((name, n) => [name, result(n)])),
  }));
}

/** Makes a small, upright JPEG without metadata such as the place it was taken. */
export function shrink(engine: WebAssembly.Module, image: ArrayBuffer): Copy {
  return use<Shrinker, Copy>(engine, image, "shrink", (exports) => {
    const { memory, copy_start, copy_length } = exports;
    const start = copy_start();
    return { image: memory.buffer.slice(start, start + copy_length()) };
  });
}

function use<Exports extends Memory, Answer>(
  engine: WebAssembly.Module,
  image: ArrayBuffer,
  name: "score" | "shrink",
  read: (exports: Exports) => Answer,
): Answer | { error: ModerationError } {
  // A fresh instance per image: nothing carries over and nothing needs freeing.
  const exports = new WebAssembly.Instance(engine)
    .exports as unknown as Exports & Record<typeof name, Scorer["score"]>;
  try {
    const pointer = exports.alloc(image.byteLength);
    new Uint8Array(exports.memory.buffer).set(new Uint8Array(image), pointer);
    const code = exports[name](pointer, image.byteLength);
    return code === 0 ? read(exports) : { error: ERRORS[code - 1] };
  } catch (error) {
    if (!(error instanceof WebAssembly.RuntimeError)) throw error;
    // The engine traps when an image needs more memory than it may use.
    console.warn(`The engine stopped: ${error.message}`);
    return { error: "too_large" };
  }
}
