// Times photo checks on a deployed example app, the built-in models first:
// `CONVEX_URL=https://… npm run bench -- [typesafe/jev-1.14 …]`
import { api, connect, fixture } from "./deployment.mjs";

const RUNS = 20;
const TOGETHER = 16;
const client = connect();
const image = new Uint8Array(fixture("astronaut.jpg")).buffer;

async function time(call) {
  const start = performance.now();
  await call();
  return performance.now() - start;
}

function print(name, times) {
  const at = (share) =>
    times.toSorted((a, b) => a - b)[Math.floor(times.length * share)];
  const [median, p95] = [at(0.5), at(0.95)].map((ms) => `${ms.toFixed(0)} ms`);
  console.log(`${name.padEnd(44)} median ${median}, p95 ${p95}`);
}

const checks = [
  "nsfw()",
  "quick()",
  "quick() and nsfw()",
  ...process.argv.slice(2),
].map((model) => {
  const inside = [];
  const check = async () => {
    const { error, ms } = await client.action(api.playground.check, {
      model,
      rule: "Shows nudity or sexual content.",
      image,
    });
    if (error) throw new Error(`${model} could not check it: ${error}`);
    inside.push(ms);
  };
  return { model, check, inside, times: [] };
});
const ping = () => client.query(api.posts.mine, { author: "nobody" });

for (const { model, check } of checks) {
  console.log(`${model}, first check: ${(await time(check)).toFixed(0)} ms`);
}
const trips = [];
for (let i = 0; i < RUNS; i++) {
  trips.push(await time(ping));
  for (const { check, times } of checks) times.push(await time(check));
}
print("An empty query, for the network", trips);
for (const { model, check, inside, times } of checks) {
  print(`${model}, inside Convex`, inside.slice(1));
  print(model, times);
  print(
    `${model}, ${TOGETHER} at once, each`,
    await Promise.all(Array.from({ length: TOGETHER }, () => time(check))),
  );
}
