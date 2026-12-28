"use node";
import { customModelArgs, customModelReturns } from "convex-moderation";
import { openModel } from "convex-moderation/onnx";
import { internalAction } from "./_generated/server";

const detect = openModel({
  repo: "onnx-community/nsfw_image_detection-ONNX",
  revision: "1ceb3c7fe1e9f3f2507e6df577437f23a9149fd5",
});

export const score = internalAction({
  args: customModelArgs,
  returns: customModelReturns,
  handler: async (_ctx, { image }) => await detect(image),
});
