import rateLimiter from "@convex-dev/rate-limiter/convex.config";
import staticHosting from "@convex-dev/static-hosting/convex.config";
import { defineApp } from "convex/server";
import moderation from "convex-image-moderation/convex.config";

const app = defineApp({ httpPrefix: "/api" });
app.use(moderation);
app.use(rateLimiter);
app.use(staticHosting, { httpPrefix: "/" });

export default app;
