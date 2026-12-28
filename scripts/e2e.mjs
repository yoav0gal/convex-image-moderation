// Runs the example app's whole flow against a real Convex backend.
import assert from "node:assert/strict";
import { api, connect, fixture, upload } from "./deployment.mjs";

const client = connect();
const author = `e2e-${Date.now()}`;
const mine = async (id) =>
  (await client.query(api.posts.mine, { author })).find(
    (post) => post._id === id,
  );

async function decided(id) {
  for (let tries = 0; tries < 60; tries++) {
    const post = await mine(id);
    if (post.moderation.decision !== "pending") return post;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`No decision about ${id} after 30 seconds`);
}

async function create(text, image) {
  const id = await client.mutation(api.posts.create, {
    author,
    text,
    image: image && (await upload(client, fixture(image))),
  });
  return await decided(id);
}

const portrait = await create("Hello", "astronaut.jpg");
assert.equal(portrait.moderation.decision, "allow");
assert.equal(portrait.visible, true);
console.log("✓ allows a portrait", portrait.moderation.scores);

const nude = await create("Art", "venus.jpg");
assert.notEqual(nude.moderation.decision, "allow");
assert.equal(nude.visible, false);
console.log("✓ holds back a nude", nude.moderation.scores);

const animated = await create("Moving", "animated.webp");
assert.equal(animated.moderation.decision, "review");
assert.equal(animated.moderation.error, "animated");
console.log("✓ sends what it cannot check to review");

const contact = await create("Write to me at someone@example.com");
assert.deepEqual(contact.moderation.reasons, ["contactInfo"]);
console.log("✓ runs a custom model");

const rude = await create("Oh, Go to HELL!");
assert.equal(rude.moderation.decision, "block");
assert.deepEqual(rude.moderation.reasons, ["words"]);
console.log("✓ blocks a word from the list");

await client.mutation(api.posts.report, {
  id: portrait._id,
  reporter: "ann",
  reason: "Not them",
});
assert.equal((await mine(portrait._id)).visible, false);
console.log("✓ a report hides a post until somebody looks");

const queue = await client.query(api.posts.reviewQueue, {
  paginationOpts: { numItems: 100, cursor: null },
});
const { version } = queue.page.find((item) => item.id === portrait._id);
await client.mutation(api.posts.resolve, {
  id: portrait._id,
  version,
  decision: "allow",
  moderator: "mod",
});
assert.equal((await mine(portrait._id)).visible, true);
console.log("✓ a moderator puts it back");

for (const { _id: id } of await client.query(api.posts.mine, { author })) {
  await client.mutation(api.posts.remove, { id });
}
assert.deepEqual(await client.query(api.posts.mine, { author }), []);
console.log("✓ removes everything");
