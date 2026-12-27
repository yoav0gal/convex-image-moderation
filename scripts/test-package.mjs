// Installs the packed npm tarball in a new app and pushes it to a local backend.
// Pass a version of Convex to try, or leave it out for the one used here.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const app = mkdtempSync(join(tmpdir(), "convex-moderation-"));
const run = (cwd, command, ...args) =>
  execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, CONVEX_AGENT_MODE: "anonymous" },
  });

const [{ filename, size, files }] = JSON.parse(
  run(
    root,
    "npm",
    "pack",
    "--json",
    "--ignore-scripts",
    "--pack-destination",
    app,
  ),
);
console.log(`✓ packs ${files.length} files, ${(size / 1e6).toFixed(1)} MB`);

const { devDependencies } = JSON.parse(
  readFileSync(join(root, "package.json"), "utf8"),
);
writeFileSync(
  join(app, "package.json"),
  JSON.stringify({
    private: true,
    type: "module",
    dependencies: {
      "convex-moderation": `file:${filename}`,
      convex: process.argv[2] ?? devDependencies.convex,
      typescript: "^7.1.2",
      "@types/node": devDependencies["@types/node"],
    },
  }),
);
cpSync(join(root, "example/convex"), join(app, "convex"), {
  recursive: true,
  filter: (path) => !/_generated|\.test\.ts$/.test(path),
});
run(app, "npm", "install", "--no-audit", "--no-fund");
console.log("✓ installs");
run(app, "npx", "convex", "dev", "--once", "--typecheck", "enable");
console.log("✓ typechecks and deploys");
