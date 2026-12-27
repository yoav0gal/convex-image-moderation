import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";

export const api = anyApi;

/** The example app, at CONVEX_URL or wherever `npx convex dev` last put it. */
export function connect() {
  let url = process.env.CONVEX_URL;
  if (!url) {
    const env = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
    url = /^(?:VITE_)?CONVEX_URL=(\S+)/m.exec(env)?.[1];
  }
  if (!url) throw new Error("Set CONVEX_URL or run `npx convex dev` first");
  return new ConvexHttpClient(url, { logger: false });
}

export function fixture(name) {
  return readFileSync(
    fileURLToPath(new URL(`../test-fixtures/${name}`, import.meta.url)),
  );
}

export async function upload(client, body) {
  const url = await client.mutation(api.posts.generateUploadUrl);
  const response = await fetch(url, { method: "POST", body });
  if (!response.ok) throw new Error(`Upload failed: ${response.status}`);
  return (await response.json()).storageId;
}
