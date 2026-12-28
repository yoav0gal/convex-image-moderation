// Installs the packed npm tarball in a new app, the way a user would.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("..", import.meta.url));

/** Leaves out any deployment this shell points at, so that the app gets a local one. */
export const localEnv = () => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/CONVEX/.test(name)),
  ),
  CONVEX_AGENT_MODE: "anonymous",
});

const run = (cwd, command, ...args) =>
  execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    env: localEnv(),
  });

/** `example` is a folder in this repository to copy into the app. */
export function createApp(example, target, manifest) {
  const app = mkdtempSync(join(tmpdir(), "convex-image-moderation-"));
  const pack = ["pack", "--json", "--ignore-scripts", "--pack-destination"];
  const [{ filename, size, files }] = JSON.parse(
    run(root, "npm", ...pack, app),
  );
  console.log(`✓ packs ${files.length} files, ${(size / 1e6).toFixed(1)} MB`);

  cpSync(join(root, example), join(app, target), {
    recursive: true,
    filter: (path) =>
      !/_generated|node_modules|\.convex|\.env|\.test\.ts$/.test(path),
  });
  const { dependencies, ...rest } = manifest;
  dependencies["convex-image-moderation"] = `file:${filename}`;
  writeFileSync(
    join(app, "package.json"),
    JSON.stringify({ ...rest, private: true, type: "module", dependencies }),
  );
  run(app, "npm", "install", "--no-audit", "--no-fund");
  console.log("✓ installs");
  return {
    app,
    deploy: (...args) =>
      run(
        app,
        "npx",
        "convex",
        "dev",
        "--once",
        "--typecheck",
        "enable",
        ...args,
      ),
  };
}

export const manifest = (path) =>
  JSON.parse(readFileSync(join(root, path), "utf8"));
