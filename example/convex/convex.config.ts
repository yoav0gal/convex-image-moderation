import { defineApp } from "convex/server";
import { v } from "convex/values";
import moderation from "convex-image-moderation/convex.config.js";

const app = defineApp({ env: { OPENAI_API_KEY: v.optional(v.string()) } });
app.use(moderation, { env: { OPENAI_API_KEY: app.env.OPENAI_API_KEY } });

export default app;
