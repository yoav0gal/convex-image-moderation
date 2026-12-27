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
  "!./component/nsfw.ts",
]);

/**
 * Registers the component with a `convex-test` instance.
 *
 * Vite cannot load the WebAssembly engine the way Convex does, so `nsfw()`
 * returns the score you choose here instead of looking at the image.
 */
export function register<
  Schema extends SchemaDefinition<GenericSchema, boolean>,
>(
  t: TestConvex<Schema>,
  name: string = "moderation",
  { nsfw = 0 }: { nsfw?: number | ((image: ArrayBuffer) => number) } = {},
) {
  const score = internalActionGeneric(
    async (_ctx, { image }: { image: ArrayBuffer }) => ({
      scores: { nsfw: typeof nsfw === "number" ? nsfw : nsfw(image) },
    }),
  );
  workpool.register(t, `${name}/workpool`);
  t.registerComponent(name, schema, {
    ...modules,
    "./component/nsfw.ts": async () => ({ score }),
  });
  return componentsGeneric()[name] as unknown as ComponentApi;
}
export default { register, schema, modules };
