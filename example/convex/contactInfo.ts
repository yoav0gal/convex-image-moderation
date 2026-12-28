import { customModelArgs, customModelReturns } from "convex-image-moderation";
import { internalAction } from "./_generated/server.js";

const CONTACT =
  /[\w.+-]+@[\w-]+\.\w{2,}|(?:\+?\d[\s().-]*){9,}|(?:^|\s)@\w{3,}/;

/** A model can be any action that returns scores. This one is a regular expression. */
export const score = internalAction({
  args: customModelArgs,
  returns: customModelReturns,
  handler: async (_ctx, { text = "" }) => ({
    contactInfo: CONTACT.test(text) ? 1 : 0,
  }),
});
