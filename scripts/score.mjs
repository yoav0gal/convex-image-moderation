// Scores image files with a built-in model: `npm run score -- [--quick] photo.jpg …`
// The quick one prints two scores, for explicit content and for gore.
import { readFileSync } from "node:fs";

const paths = process.argv.slice(2).filter((path) => path !== "--quick");
const quick = process.argv.includes("--quick");
const file = quick ? "quick.wasm" : "engine.wasm";
const engine = new WebAssembly.Module(
  readFileSync(new URL(`../src/component/${file}`, import.meta.url)),
);
const errors = ["unsupported", "corrupt", "too_large", "animated"];

for (const path of paths) {
  const file = readFileSync(path);
  const { memory, alloc, score, result } = new WebAssembly.Instance(engine)
    .exports;
  let outcome;
  try {
    const pointer = alloc(file.length);
    new Uint8Array(memory.buffer).set(file, pointer);
    const code = score(pointer, file.length);
    const scores = (quick ? [0, 1] : [0]).map((n) => result(n).toFixed(4));
    outcome = code === 0 ? scores.join("\t") : errors[code - 1];
  } catch {
    outcome = "too_large";
  }
  console.log(`${outcome}\t${path}`);
}
