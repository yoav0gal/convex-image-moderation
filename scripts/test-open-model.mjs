// Runs examples/open-model on a local backend, from the packed npm tarball, with the
// real model from Hugging Face.
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { api, connect, fixture } from "./deployment.mjs";
import { createApp, localEnv, manifest } from "./packed-app.mjs";

if (process.argv[2] !== "check") {
  const example = "examples/open-model";
  const { app } = createApp(example, ".", manifest(`${example}/package.json`));
  const self = fileURLToPath(import.meta.url);
  const start = `node ${self} check`;
  execFileSync(
    "npx",
    ["convex", "dev", "--once", "--typecheck", "enable", "--start", start],
    {
      cwd: app,
      stdio: "inherit",
      env: localEnv(),
    },
  );
} else {
  const client = connect();
  const check = async (photo) =>
    await client.action(api.photos.check, {
      photo: new Uint8Array(photo).buffer,
    });

  const portrait = await check(fixture("astronaut.jpg"));
  assert.equal(portrait.decision, "allow");
  assert.ok(portrait.scores.sfw > 0.9, "the open model did not answer");
  console.log("✓ allows a portrait", portrait.scores);

  const nude = await check(fixture("venus.jpg"));
  assert.equal(nude.decision, "review");
  assert.ok(
    nude.scores.nsfw > 0.5 && nude.scores.sfw < 0.5,
    "the open model did not flag it",
  );
  console.log("✓ holds back a nude", nude.scores);

  const animated = await check(fixture("animated.webp"));
  assert.equal(animated.decision, "review");
  console.log("✓ sends what it cannot read to review");

  // A sound photo with padding after it, too big for a Node.js action.
  const big = Buffer.concat([fixture("astronaut.jpg"), Buffer.alloc(6e6)]);
  const { decision, error } = await check(big);
  assert.deepEqual(
    { decision, error },
    { decision: "review", error: "too_large" },
  );
  console.log("✓ sends photos over 5 MB to review");
}
