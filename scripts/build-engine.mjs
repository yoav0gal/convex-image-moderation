// Rebuilds src/component/engine.wasm from the published model. Needs Rust and uv.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const engine = fileURLToPath(new URL("../engine/", import.meta.url));
const run = (command, ...args) =>
  execFileSync(command, args, { cwd: engine, stdio: "inherit" });

if (!existsSync(`${engine}weights.bin`)) run("uv", "run", "export_weights.py");

// Panic messages hold source paths. Without this the file would differ per machine.
const cargo = process.env.CARGO_HOME ?? `${homedir()}/.cargo`;
const remap = `target.wasm32-unknown-unknown.rustflags=["--remap-path-prefix=${cargo}=/cargo"]`;
run("cargo", "build", "--release", "--locked", "--config", remap);

const built = fileURLToPath(
  new URL("../src/component/engine.wasm", import.meta.url),
);
copyFileSync(
  `${engine}target/wasm32-unknown-unknown/release/moderation_engine.wasm`,
  built,
);
chmodSync(built, 0o644);
