// Runs open image classifiers from Hugging Face inside a Convex Node.js action.
import * as ort from "onnxruntime-web";
import sharp from "sharp";

export type OpenModel = {
  /** A public Hugging Face model with ONNX files, like "AdamCodd/vit-base-nsfw-detector". */
  repo: string;
  /** The full commit to use. A branch could change under you, so it is refused. */
  revision: string;
  /** Which ONNX file to run. The default has 4-bit weights. */
  file?: string;
  /**
   * The biggest file to load, 60 MB by default. That is what fits in the 512 MB of
   * a Node.js action. Raise it together with `node.defaultMemoryMb` in `convex.json`.
   */
  maxBytes?: number;
  /** Names for the scores, in the model's order. Only needed if it has none of its own. */
  labels?: string[];
};

const MAX_PIXELS = 50_000_000;
/** Models see the photo squashed to a square, which ruins very long ones. */
const MAX_ASPECT = 3;
const TIMEOUT_MS = 60_000;
/** How the numbers in `preprocessor_config.json` are called in sharp. */
const KERNELS = { 1: "lanczos3", 2: "linear", 3: "cubic" } as const;

type Classifier = {
  session: ort.InferenceSession;
  labels: string[];
  independent: boolean;
  width: number;
  height: number;
  kernel: (typeof KERNELS)[keyof typeof KERNELS];
  /** Turns a color value from 0 to 255 into what the model expects, per channel. */
  prepare: ((value: number) => number)[];
};

/**
 * Loads an open image classifier and returns a function that scores photos with
 * it. Call this at the top of a `"use node"` file, so that the model stays in
 * memory between checks, and hand photos to the result in a `custom()` action.
 *
 * Only the model is downloaded from Hugging Face. Photos are not sent anywhere.
 */
export function openModel({
  repo,
  revision,
  file = "onnx/model_q4.onnx",
  maxBytes = 60_000_000,
  labels,
}: OpenModel) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw new Error(`"${repo}" is not a Hugging Face model like "owner/name"`);
  if (!/^[0-9a-f]{40}$/.test(revision))
    throw new Error("revision has to be a full commit hash of the model");
  const url = `https://huggingface.co/${repo}/resolve/${revision}/`;
  if (new URL(file, url).href !== url + file)
    throw new Error(`"${file}" is not the path of a file in ${repo}`);
  let loading: Promise<Classifier> | undefined;

  /** Scores each of the model's labels from 0 to 1, or returns null for a file it cannot read. */
  return async function score(
    image: ArrayBuffer | undefined,
  ): Promise<Record<string, number> | null> {
    if (!image) throw new Error("An open image model needs an image");
    loading ??= load(url, file, maxBytes, labels).catch((error) => {
      loading = undefined;
      throw error;
    });
    const model = await loading;
    const views = await decode(image, model);
    if (!views) return null;
    const scores: Record<string, number> = {};
    for (const pixels of views) {
      const seen = await classify(model, pixels);
      model.labels.forEach((label, n) => {
        scores[label] = Math.max(scores[label] ?? 0, seen[n]);
      });
    }
    return scores;
  };
}

async function load(
  url: string,
  file: string,
  maxBytes: number,
  labels?: string[],
): Promise<Classifier> {
  const json = async (name: string) =>
    await (await download(url + name)).json();
  const [[config, processor], weights] = await Promise.all([
    json("config.json").then(async (config) => [
      config,
      config.pretrained_cfg
        ? fromTimm(config.pretrained_cfg)
        : await json("preprocessor_config.json"),
    ]),
    download(url + file, maxBytes).then((response) => response.arrayBuffer()),
  ]);
  // The size above can be of a compressed file.
  if (weights.byteLength > maxBytes)
    throw new Error(tooBig(url + file, weights.byteLength, maxBytes));
  const { width, height } = processor.size ?? {};
  // What a setting means when it is left out depends on the type.
  const type =
    processor.image_processor_type ?? processor.feature_extractor_type;
  const isViT = /^ViT(ImageProcessor|FeatureExtractor)/.test(type);
  const crops = !isViT && processor.do_center_crop !== false;
  const resample = processor.resample ?? (isViT ? 2 : undefined);
  const kernel = KERNELS[resample as keyof typeof KERNELS];
  const normal = processor.do_normalize !== false;
  // Anything else would still give scores, only wrong ones.
  if (
    !width ||
    !height ||
    !kernel ||
    crops ||
    processor.do_resize === false ||
    (normal && !(processor.image_mean?.[2] >= 0 && processor.image_std?.[2])) ||
    Object.keys(processor).some((step) => processor[step] && !isKnown(step))
  ) {
    throw new Error(
      `${url} prepares photos in a way that openModel() does not support`,
    );
  }
  const id2label: Record<string, string> =
    config.id2label ?? config.label_names ?? {};
  const names = labels ?? Object.keys(id2label).map((_, n) => id2label[n]);
  if (names.includes(undefined!))
    throw new Error(
      `${url} does not number its labels from 0. Pass \`labels\``,
    );
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(weights, {
    executionProviders: ["wasm"],
  });
  const scale =
    processor.do_rescale === false ? 1 : (processor.rescale_factor ?? 1 / 255);
  return {
    session,
    labels: names,
    // The same rule as in Hugging Face's own pipeline.
    independent:
      config.problem_type === "multi_label_classification" ||
      names.length === 1,
    width,
    height,
    kernel,
    prepare: [0, 1, 2].map((channel) => {
      const mean = normal ? processor.image_mean[channel] : 0;
      const deviation = normal ? processor.image_std[channel] : 1;
      return (value) => (value * scale - mean) / deviation;
    }),
  };
}

/** Models made with timm keep the same settings in `config.json`, under other names. */
function fromTimm(settings: {
  crop_mode?: string;
  crop_pct?: number;
  input_size: number[];
  interpolation: string;
  mean: number[];
  std: number[];
}) {
  return {
    do_center_crop: settings.crop_mode !== "squash" || settings.crop_pct !== 1,
    size: { height: settings.input_size[1], width: settings.input_size[2] },
    resample: { lanczos: 1, bilinear: 2, bicubic: 3 }[settings.interpolation],
    image_mean: settings.mean,
    image_std: settings.std,
  };
}

/** Whether we follow a setting, or can ignore it. Models have many ways to crop and pad. */
function isKnown(step: string) {
  const changes = /^do_|^rescale_offset$|^include_top$/;
  return (
    !changes.test(step) ||
    ["do_resize", "do_rescale", "do_normalize", "do_convert_rgb"].includes(step)
  );
}

const tooBig = (url: string, size: number, maxBytes: number) =>
  `${url} has ${size} bytes, more than the ${maxBytes} that openModel() allows`;

async function download(url: string, maxBytes = Infinity) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const size = Number(response.headers.get("Content-Length") ?? Infinity);
  if (size > maxBytes) {
    await response.body?.cancel();
    throw new Error(tooBig(url, size, maxBytes));
  }
  return response;
}

/** The photo as raw pixels, on white and on black if it has transparency. */
async function decode(
  image: ArrayBuffer,
  { width, height, kernel }: Classifier,
): Promise<Uint8Array[] | null> {
  const bytes = Buffer.from(image);
  try {
    const photo = sharp(bytes, {
      limitInputPixels: MAX_PIXELS,
      failOn: "error",
    });
    const info = await photo.metadata();
    const readable = ["jpeg", "png", "webp"].includes(info.format);
    const long = Math.max(info.width, info.height);
    const short = Math.min(info.width, info.height);
    const animated =
      (info.pages ?? 1) > 1 || (info.format === "png" && isAnimatedPng(bytes));
    if (!readable || animated || long > short * MAX_ASPECT) return null;
    const see = (background: string) =>
      photo
        .clone()
        .autoOrient()
        .flatten({ background })
        .resize(width, height, { fit: "fill", kernel })
        .toColourspace("srgb")
        .raw({ depth: "uchar" })
        .toBuffer();
    const views = [await see("white")];
    if (info.hasAlpha) views.push(await see("black"));
    return views;
  } catch (error) {
    console.warn("An open model could not read a photo", error);
    return null;
  }
}

/** sharp shows the first frame of an animated PNG without mentioning the others. */
function isAnimatedPng(bytes: Buffer) {
  for (let at = 8; at + 8 <= bytes.length;) {
    const type = bytes.toString("latin1", at + 4, at + 8);
    if (type === "IDAT") return false;
    if (type === "acTL") return true;
    at += 12 + bytes.readUInt32BE(at);
  }
  throw new Error("This PNG has no pixels");
}

async function classify(
  { session, labels, independent, width, height, prepare }: Classifier,
  pixels: Uint8Array,
): Promise<number[]> {
  const area = width * height;
  const input = new Float32Array(3 * area);
  for (let n = 0; n < area; n++) {
    for (let channel = 0; channel < 3; channel++) {
      input[channel * area + n] = prepare[channel](pixels[n * 3 + channel]);
    }
  }
  const { logits } = await session.run({
    [session.inputNames[0]]: new ort.Tensor("float32", input, [
      1,
      3,
      height,
      width,
    ]),
  });
  const values = logits ? [...(logits.data as Float32Array)] : [];
  if (!values.length || values.length !== labels.length) {
    throw new Error(
      `The model gives ${values.length} scores and has ${labels.length} labels`,
    );
  }
  if (independent) return values.map((value) => 1 / (1 + Math.exp(-value)));
  const top = Math.max(...values);
  const weights = values.map((value) => Math.exp(value - top));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight) => weight / total);
}
