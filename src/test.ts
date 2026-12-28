/// <reference types="vite/client" />
import type { TestConvex } from "convex-test";
import {
  componentsGeneric,
  internalActionGeneric,
  type GenericSchema,
  type SchemaDefinition,
} from "convex/server";
import workpool from "@convex-dev/workpool/test";
import type { ComponentApi } from "./component/_generated/component.js";
import schema from "./component/schema.js";

const modules = import.meta.glob([
  "./component/**/*.ts",
  "!./component/**/*.test.ts",
  "!./component/{nsfw,quick,shrink}.ts",
]);

/** One white pixel. */
const JPEG = Uint8Array.from(
  atob(
    "/9j/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AQH//2Q==",
  ),
  (char) => char.charCodeAt(0),
);

type Category = "nsfw" | "explicit" | "gore";
/** A score from 0 to 1, or a function that gives one for the bytes of an image. */
type Score = number | ((image: ArrayBuffer) => number);

/**
 * Registers the component with a `convex-test` instance.
 *
 * Vite cannot load the WebAssembly engines the way Convex does, so `nsfw()` and
 * `quick()` return the scores you choose here instead of looking at the image.
 * Models that get a small copy of the photo get a single white pixel instead.
 */
export function register<
  Schema extends SchemaDefinition<GenericSchema, boolean>,
>(
  t: TestConvex<Schema>,
  name: string = "moderation",
  { nsfw = 0, explicit = 0, gore = 0 }: Partial<Record<Category, Score>> = {},
) {
  const model = (scores: Record<string, Score>) => ({
    score: internalActionGeneric(
      async (_ctx, { image }: { image: ArrayBuffer }) => ({
        scores: Object.fromEntries(
          Object.entries(scores).map(([name, score]) => [
            name,
            typeof score === "number" ? score : score(image),
          ]),
        ),
      }),
    ),
  });
  workpool.register(t, `${name}/workpool`);
  t.registerComponent(name, schema, {
    ...modules,
    "./component/nsfw.ts": async () => model({ nsfw }),
    "./component/quick.ts": async () => model({ explicit, gore }),
    "./component/shrink.ts": async () => ({
      copy: internalActionGeneric(async () => ({ image: JPEG.buffer })),
    }),
  });
  return componentsGeneric()[name] as unknown as ComponentApi;
}
export default { register, schema, modules };
