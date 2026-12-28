// @vitest-environment node
import { readFileSync } from "node:fs";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { openModel } from "./onnx.js";

const file = (name: string) => readFileSync(`test-fixtures/${name}`);
const bytes = (data: Uint8Array) => new Uint8Array(data).buffer;

const model = { repo: "someone/colors", revision: "a".repeat(40) };
const processor = {
  image_processor_type: "ViTImageProcessor",
  do_resize: true,
  size: { width: 8, height: 8 },
  resample: 2,
  image_mean: [0.5, 0.5, 0.5],
  image_std: [0.5, 0.5, 0.5],
};
const config = {
  id2label: { 0: "red", 1: "green", 2: "blue" },
  problem_type: "multi_label_classification",
};
const weights = (size?: number) => {
  const data = file("mean-color.onnx");
  const headers = { "Content-Length": String(size ?? data.length) };
  return new Response(bytes(data), { headers });
};
/** What Hugging Face answers. The model's scores are the mean of each color. */
let repo: Record<string, () => Response>;
const fetched = vi.fn();

beforeEach(() => {
  repo = {
    "config.json": () => Response.json(config),
    "preprocessor_config.json": () => Response.json(processor),
    "onnx/model_q4.onnx": () => weights(),
  };
  fetched.mockClear();
  vi.stubGlobal("fetch", async (url: string) => {
    fetched(url);
    const root = `https://huggingface.co/${model.repo}/resolve/${model.revision}/`;
    return (
      repo[url.slice(root.length)]?.() ?? new Response("", { status: 404 })
    );
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

const solid = (background: string | object, width = 20, height = 20) =>
  sharp({ create: { width, height, channels: 4, background } });
const score = async (image: Uint8Array, options = {}) =>
  await openModel({ ...model, ...options })(bytes(image));
/** A PNG with a text chunk right after its header. */
const withComment = (png: Buffer, comment: string) => {
  const chunk = Buffer.concat([
    Buffer.from("tEXtnote\0"),
    Buffer.from(comment),
  ]);
  const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  size.writeUInt32BE(chunk.length - 4);
  sum.writeUInt32BE(crc32(chunk));
  const header = 33;
  return Buffer.concat([
    png.subarray(0, header),
    size,
    chunk,
    sum,
    png.subarray(header),
  ]);
};
const sigmoid = (value: number) => 1 / (1 + Math.exp(-value));

describe("openModel", () => {
  test("prepares colors the way the model asks for", async () => {
    const photo = await solid("rgb(255, 0, 51)").png().toBuffer();
    const scores = (await score(photo))!;
    expect(Object.keys(scores)).toEqual(["red", "green", "blue"]);
    expect(scores.red).toBeCloseTo(sigmoid(1), 4);
    expect(scores.green).toBeCloseTo(sigmoid(-1), 4);
    expect(scores.blue).toBeCloseTo(sigmoid(-0.6), 4);
  });

  test("shares one point between labels unless they are independent", async () => {
    repo["config.json"] = () =>
      Response.json({ ...config, problem_type: "single_label_classification" });
    const scores = (await score(await solid("white").png().toBuffer()))!;
    expect(scores.red).toBeCloseTo(1 / 3, 4);
  });

  test("uses the labels it is given", async () => {
    const photo = await solid("white").png().toBuffer();
    const scores = await score(photo, { labels: ["a", "b", "c"] });
    expect(Object.keys(scores!)).toEqual(["a", "b", "c"]);
    await expect(score(photo, { labels: ["a"] })).rejects.toThrow(
      "gives 3 scores and has 1 labels",
    );
  });

  test("looks at see-through photos on white and on black", async () => {
    const clear = await solid({ r: 0, g: 0, b: 0, alpha: 0 }).png().toBuffer();
    expect((await score(clear))!.red).toBeCloseTo(sigmoid(1), 4);
    const ghost = await solid({ r: 255, g: 255, b: 255, alpha: 0.5 });
    expect((await score(await ghost.png().toBuffer()))!.red).toBeCloseTo(
      sigmoid(1),
      2,
    );
  });

  test("sees what only shows on black", async () => {
    // This model scores darkness, by turning the colors around.
    repo["preprocessor_config.json"] = () =>
      Response.json({ ...processor, image_std: [-0.5, -0.5, -0.5] });
    const clear = await solid({ r: 0, g: 0, b: 0, alpha: 0 }).png().toBuffer();
    expect((await score(clear))!.red).toBeCloseTo(sigmoid(1), 4);
  });

  test("reads the settings of timm models from config.json", async () => {
    const settings = {
      crop_mode: "squash",
      crop_pct: 1,
      input_size: [3, 8, 8],
      interpolation: "bicubic",
      mean: [0.5, 0.5, 0.5],
      std: [0.5, 0.5, 0.5],
    };
    const timm = (changes: object) => () =>
      Response.json({
        label_names: ["red", "green", "blue"],
        problem_type: "multi_label_classification",
        pretrained_cfg: { ...settings, ...changes },
      });
    delete repo["preprocessor_config.json"];
    repo["config.json"] = timm({});
    const photo = await solid("rgb(255, 0, 51)").png().toBuffer();
    const scores = (await score(photo))!;
    expect(Object.keys(scores)).toEqual(["red", "green", "blue"]);
    expect(scores.red).toBeCloseTo(sigmoid(1), 4);
    expect(scores.blue).toBeCloseTo(sigmoid(-0.6), 4);
    for (const crop of [{ crop_mode: "center" }, { crop_pct: 0.9 }]) {
      repo["config.json"] = timm(crop);
      await expect(score(photo)).rejects.toThrow("does not support");
    }
  });

  test("accepts other types that spell their settings out", async () => {
    const image_processor_type = "DeiTImageProcessor";
    repo["preprocessor_config.json"] = () =>
      Response.json({
        ...processor,
        image_processor_type,
        do_center_crop: false,
      });
    const photo = await solid("white").png().toBuffer();
    expect((await score(photo))!.red).toBeCloseTo(sigmoid(1), 4);
  });

  test("returns null for what it cannot read", async () => {
    const png = await solid("red").png().toBuffer();
    for (const image of [
      new Uint8Array(),
      file("animated.webp"),
      file("one-frame.png"),
      withComment(file("one-frame.png"), "IDAT"),
      withComment(png, "x").subarray(0, 45),
      await solid("red").gif().toBuffer(),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9"/>'),
      file("venus.jpg").subarray(0, 3000),
      await solid("red", 90, 20).png().toBuffer(),
    ]) {
      expect(await score(image)).toBeNull();
    }
    expect(await score(withComment(png, "acTL"))).not.toBeNull();
  });

  test("downloads the model once, and tries again if that failed", async () => {
    const photo = bytes(await solid("red").png().toBuffer());
    const detect = openModel(model);
    repo["onnx/model_q4.onnx"] = () => new Response("", { status: 503 });
    await expect(detect(photo)).rejects.toThrow("answered 503");
    repo["onnx/model_q4.onnx"] = () => weights();
    await Promise.all([detect(photo), detect(photo)]);
    await detect(photo);
    expect(fetched).toHaveBeenCalledTimes(6);
  });

  test("refuses models it would get wrong", async () => {
    const photo = await solid("red").png().toBuffer();
    for (const change of [
      { do_center_crop: true },
      { size: { shortest_edge: 8 } },
      { resample: 0 },
      { do_resize: false },
      { do_flip_channel_order: true },
      { do_pad: true },
      // These crop unless told otherwise.
      { image_processor_type: "DeiTImageProcessor" },
      { image_processor_type: "DeiTImageProcessor", do_center_crop: null },
      { image_processor_type: undefined },
      { rescale_offset: true },
      { image_mean: undefined },
    ]) {
      repo["preprocessor_config.json"] = () =>
        Response.json({ ...processor, ...change });
      await expect(score(photo)).rejects.toThrow("does not support");
    }
    repo["preprocessor_config.json"] = () => Response.json(processor);
    repo["config.json"] = () =>
      Response.json({ ...config, id2label: { 1: "a", 2: "b", 3: "c" } });
    await expect(score(photo)).rejects.toThrow("number its labels from 0");
    repo["config.json"] = () => Response.json(config);

    repo["onnx/model_q4.onnx"] = () => weights(90_000_000);
    await expect(score(photo)).rejects.toThrow("has 90000000 bytes");
    await expect(score(photo, { maxBytes: 1e8 })).resolves.not.toBeNull();
    repo["onnx/model_q4.onnx"] = () => weights(10);
    await expect(score(photo, { maxBytes: 100 })).rejects.toThrow("153 bytes");
    for (const file of ["../main/model.onnx", "%2e%2e/main/model.onnx"]) {
      expect(() => openModel({ ...model, file })).toThrow("not the path");
    }
    repo["onnx/model_q4.onnx"] = () => new Response("of unknown size");
    await expect(score(photo)).rejects.toThrow("has Infinity bytes");
    expect(() => openModel({ ...model, revision: "main" })).toThrow(
      "full commit hash",
    );
    expect(() => openModel({ ...model, repo: "https://x" })).toThrow(
      "is not a Hugging Face model",
    );
  });
});
