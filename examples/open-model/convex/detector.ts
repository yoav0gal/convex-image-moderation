"use node";
import { customModelArgs, customModelReturns } from "convex-image-moderation";
import { openModel } from "convex-image-moderation/onnx";
import { internalAction } from "./_generated/server";

const detect = openModel({
  repo: "afterglow-sh/nsfw-classifier-vision-mini",
  revision: "0d6c1236c73c368618f1511c1efbfc8e8f4172cd",
  file: "onnx/model.onnx",
});

export const score = internalAction({
  args: customModelArgs,
  returns: customModelReturns,
  handler: async (_ctx, { image }) => await detect(image),
});
