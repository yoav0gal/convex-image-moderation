// Rebuilds the WebAssembly files in src/component from source and the published models.
// Needs Rust and uv.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const engine = fileURLToPath(new URL("../engine/", import.meta.url));
const run = (command, ...args) =>
  execFileSync(command, args, { cwd: engine, stdio: "inherit" });

// Panic messages hold source paths. Without this the file would differ per machine.
const cargo = process.env.CARGO_HOME ?? `${homedir()}/.cargo`;
const remap = `target.wasm32-unknown-unknown.rustflags=["--remap-path-prefix=${cargo}=/cargo"]`;
const engines = [
  ["engine.wasm", "weights.bin", "export_weights.py"],
  ["quick.wasm", "quick.bin", "export_quick.py", "--features", "quick"],
  ["shrink.wasm", null, null, "--features", "shrink"],
];
for (const [name, weights, exporter, ...features] of engines) {
  if (weights && !existsSync(engine + weights)) run("uv", "run", exporter);
  const flags = ["--release", "--locked", "--config", remap, ...features];
  run("cargo", "build", ...flags);
  const built = fileURLToPath(
    new URL(`../src/component/${name}`, import.meta.url),
  );
  copyFileSync(
    `${engine}target/wasm32-unknown-unknown/release/moderation_engine.wasm`,
    built,
  );
  chmodSync(built, 0o644);
}
