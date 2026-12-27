// Times image checks on a deployed example app: `CONVEX_URL=https://… npm run bench`
import { api, connect, fixture, upload } from "./deployment.mjs";

const RUNS = 20;
const TOGETHER = 16;
const client = connect();

async function time(call) {
  const start = performance.now();
  await call();
  return performance.now() - start;
}

function print(name, times) {
  const at = (share) =>
    times.toSorted((a, b) => a - b)[Math.floor(times.length * share)];
  const [median, p95] = [at(0.5), at(0.95)].map((ms) => `${ms.toFixed(0)} ms`);
  console.log(`${name.padEnd(28)} median ${median}, p95 ${p95}`);
}

const image = await upload(client, fixture("astronaut.jpg"));
const check = () => client.action(api.posts.checkPhoto, { image });
const ping = () => client.query(api.posts.mine, { author: "nobody" });

console.log(`first check: ${(await time(check)).toFixed(0)} ms`);

const trips = [];
const checks = [];
for (let i = 0; i < RUNS; i++) {
  trips.push(await time(ping));
  checks.push(await time(check));
}
print("empty query (network)", trips);
print("check a photo", checks);
print(
  `${TOGETHER} checks at once, each`,
  await Promise.all(Array.from({ length: TOGETHER }, () => time(check))),
);
