import { convexTest } from "convex-test";
import sharp from "sharp";
import { describe, expect, test } from "vitest";
import type { Scored } from "../shared.js";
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

async function check(
  image: Uint8Array,
  model: "nsfw" | "quick" = "nsfw",
): Promise<Scored> {
  return await convexTest({ schema, modules }).action(internal[model].score, {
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

describe("nsfw()", () => {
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
    expect(await check(fixture("lossless.jpg"))).toEqual({
      error: "unsupported",
    });
    expect(await check(emptyPng(8000, 100))).toEqual({ error: "unsupported" });
  });
});

describe("quick()", () => {
  const scores = async (name: string) => {
    const result = await check(fixture(name), "quick");
    if ("error" in result) throw new Error(result.error);
    return result.scores;
  };

  test("scores like the original model in full precision", async () => {
    // From the ONNX file its author publishes, with the same bicubic resize.
    for (const [name, explicit, gore] of [
      ["astronaut.jpg", 0.038, 0.035],
      ["venus.jpg", 0.339, 0.06],
    ] as [string, number, number][]) {
      const ours = await scores(name);
      expect(Math.abs(ours.explicit - explicit)).toBeLessThan(0.05);
      expect(Math.abs(ours.gore - gore)).toBeLessThan(0.05);
    }
  });

  test("looks at every side of a picture, like nsfw()", async () => {
    const { explicit } = await scores("venus.jpg");
    const turned = await scores("venus-rotated.jpg");
    expect(Math.abs(turned.explicit - explicit)).toBeLessThan(0.05);
    expect((await scores("venus-on-black.webp")).explicit).toBeGreaterThan(0.5);
    expect(await check(fixture("animated.webp"), "quick")).toEqual({
      error: "animated",
    });
  });
});

describe("the copy for models elsewhere", () => {
  const copy = async (image: Uint8Array) => {
    const result = await convexTest({ schema, modules }).action(
      internal.shrink.copy,
      { image: new Uint8Array(image).buffer },
    );
    if ("error" in result) throw new Error(result.error);
    return new Uint8Array(result.image);
  };
  /** Reads the size from the frame header of a JPEG. */
  const size = (jpeg: Uint8Array) => {
    let at = 2;
    while (jpeg[at + 1] !== 0xc0) at += 2 + jpeg[at + 2] * 256 + jpeg[at + 3];
    const [height, width] = [at + 5, at + 7].map(
      (at) => jpeg[at] * 256 + jpeg[at + 1],
    );
    return [width, height];
  };

  test("is upright, and keeps no metadata", async () => {
    const turned = fixture("venus-rotated.jpg");
    const text = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);
    expect(text(turned)).toContain("Exif");
    const small = await copy(turned);
    expect(text(small)).not.toContain("Exif");
    expect(size(small)).toEqual(size(await copy(fixture("venus.jpg"))));
    const result = await check(small);
    expect(result).toMatchObject({ scores: { nsfw: expect.any(Number) } });
    expect("scores" in result && result.scores.nsfw).toBeGreaterThan(0.7);
  });

  /** Transparent images are shown twice: on white, and below that on black. */
  async function halves(small: Uint8Array) {
    const [width, height] = size(small);
    return await Promise.all(
      [0, height / 2].map((top) =>
        sharp(Buffer.from(small))
          .extract({ left: 0, top, width, height: height / 2 })
          .png()
          .toBuffer(),
      ),
    );
  }

  test("shows a drawing in the color of the page behind it", async () => {
    const small = await copy(fixture("gray-on-clear.png"));
    const [width, height] = size(small);
    expect(height / width).toBeCloseTo(4 / 3);
    for (const half of await halves(small)) {
      const { channels } = await sharp(half).stats();
      expect(channels[0].stdev).toBeGreaterThan(20);
    }
  });

  test("shows a picture that only shows on a dark page", async () => {
    const [, onBlack] = await halves(
      await copy(fixture("venus-on-black.webp")),
    );
    const result = await check(onBlack);
    expect("scores" in result && result.scores.nsfw).toBeGreaterThan(0.5);
  });

  test("is refused for files the built-in models refuse", async () => {
    await expect(copy(fixture("animated.webp"))).rejects.toThrow("animated");
    await expect(copy(fixture("venus-in-profile.jpg"))).rejects.toThrow(
      "unsupported",
    );
  });
});
