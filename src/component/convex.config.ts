import { defineComponent } from "convex/server";
import { v } from "convex/values";
import workpool from "@convex-dev/workpool/convex.config.js";

const component = defineComponent("moderation", {
  env: { OPENAI_API_KEY: v.optional(v.string()) },
});
component.use(workpool, { env: { LOG_LEVEL: "WARN" } });

export default component;
