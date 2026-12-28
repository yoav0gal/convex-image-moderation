import moderation from "convex-image-moderation/convex.config";
import { defineApp } from "convex/server";

const app = defineApp();
app.use(moderation);
export default app;
