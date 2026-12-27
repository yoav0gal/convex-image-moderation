// Scores image files with the built-in model: `npm run score -- photo.jpg …`
import { readFileSync } from "node:fs";

const engine = new WebAssembly.Module(
  readFileSync(new URL("../src/component/engine.wasm", import.meta.url)),
);
const errors = ["unsupported", "corrupt", "too_large", "animated"];

for (const path of process.argv.slice(2)) {
  const file = readFileSync(path);
  const { memory, alloc, score, result } = new WebAssembly.Instance(engine)
    .exports;
  let outcome;
  try {
    const pointer = alloc(file.length);
    new Uint8Array(memory.buffer).set(file, pointer);
    const code = score(pointer, file.length);
    outcome = code === 0 ? result().toFixed(4) : errors[code - 1];
  } catch {
    outcome = "too_large";
  }
  console.log(`${outcome}\t${path}`);
}
