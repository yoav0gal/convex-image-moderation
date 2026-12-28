import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

/** Imports `.wasm` files as a compiled module, the way Convex does. */
const wasm = {
  name: "wasm-module",
  enforce: "pre",
  load(id) {
    if (!id.endsWith(".wasm")) return;
    const base64 = readFileSync(id, "base64");
    return `export default new WebAssembly.Module(
      Uint8Array.from(atob("${base64}"), (char) => char.charCodeAt(0)),
    );`;
  },
};

export default defineConfig({
  plugins: [wasm],
  test: {
    environment: "edge-runtime",
    testTimeout: 30_000,
    exclude: ["**/node_modules/**", "**/dist/**", "**/.local/**"],
    typecheck: { tsconfig: "./tsconfig.test.json" },
  },
});
