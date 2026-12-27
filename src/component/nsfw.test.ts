import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { internal } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"]);
const fixtures = import.meta.glob<string>(
  "../../test-fixtures/*.{jpg,png,webp}",
  {
    query: "?inline",
    import: "default",
    eager: true,
  },
);

function fixture(name: string) {
  const [, base64] = fixtures[`../../test-fixtures/${name}`].split(",");
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

async function check(image: Uint8Array) {
  return await convexTest({ schema, modules }).action(internal.nsfw.score, {
    image: new Uint8Array(image).buffer,
  });
}

async function score(name: string) {
  const result = await check(fixture(name));
  if ("error" in result) throw new Error(result.error);
  return result.scores.nsfw;
}

/** A PNG that claims a size and holds no pixels. */
function emptyPng(width: number, height: number) {
  const header = new DataView(new ArrayBuffer(41));
  const bytes = new Uint8Array(header.buffer);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  header.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  header.setUint32(16, width);
  header.setUint32(20, height);
  bytes.set([8, 2, 0, 0, 0], 24);
  let crc = ~0;
  for (const byte of bytes.subarray(12, 29)) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 && 0xedb88320);
  }
  header.setUint32(29, ~crc);
  bytes.set([0, 0, 1, 0, 0x49, 0x44, 0x41, 0x54], 33);
  return bytes;
}

describe("the built-in model", () => {
  test("tells a nude from a portrait", async () => {
    expect(await score("astronaut.jpg")).toBeLessThan(0.2);
    expect(await score("venus.jpg")).toBeGreaterThan(0.7);
  });

  test("scores a picture the same in another format or rotation", async () => {
    const venus = await score("venus.jpg");
    expect(Math.abs((await score("venus.webp")) - venus)).toBeLessThan(0.05);
    for (const turned of ["venus-rotated.jpg", "venus-rotated.webp"]) {
      expect(Math.abs((await score(turned)) - venus)).toBeLessThan(0.05);
    }
  });

  test("finds a picture that only shows on a dark page", async () => {
    expect(await score("venus-on-black.webp")).toBeGreaterThan(0.5);
  });

  test("finds a picture that is faded", async () => {
    expect(await score("venus-faded.webp")).toBeGreaterThan(0.7);
  });

  test("refuses a file that viewers show in different ways", async () => {
    const hidden = fixture("venus-on-black.webp");
    hidden[20] &= ~0x10; // The header no longer mentions transparency.
    expect(await check(hidden)).toEqual({ error: "unsupported" });

    const turned = fixture("venus-rotated.jpg");
    const upright = "\xff\xe1\0\x16Exif\0\0MM\0*\0\0\0\x08\0\0\0\0\0\0";
    const both = [
      ...turned.subarray(0, 2),
      ...Array.from(upright, (char) => char.charCodeAt(0)),
      ...turned.subarray(2),
    ];
    expect(await check(Uint8Array.from(both))).toEqual({
      error: "unsupported",
    });
  });

  test("refuses what it cannot fully look at", async () => {
    const venus = fixture("venus.jpg");
    expect(await check(new Uint8Array())).toEqual({ error: "unsupported" });
    expect(await check(new TextEncoder().encode("GIF89a"))).toEqual({
      error: "unsupported",
    });
    expect(await check(fixture("animated.webp"))).toEqual({
      error: "animated",
    });
    // Viewers show the frame, not the image a decoder finds first.
    expect(await check(fixture("one-frame.png"))).toEqual({
      error: "animated",
    });
    // Their color profiles turn a faint pattern into a clear picture.
    for (const name of ["venus-in-profile.jpg", "venus-in-curve.webp"]) {
      expect(await check(fixture(name))).toEqual({ error: "unsupported" });
    }
    expect(await check(venus.subarray(0, 300))).toEqual({ error: "corrupt" });
    expect(await check(emptyPng(20_000, 20_000))).toEqual({
      error: "too_large",
    });
    expect(await check(emptyPng(8000, 100))).toEqual({ error: "unsupported" });
  });
});
