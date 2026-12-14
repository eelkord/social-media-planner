import express from "express";
import { bootstrap } from "./bootstrap.js";
import { runScheduler } from "./services/app-services.js";

const { app: inner, services, config } = await bootstrap();

// Top-level Express app. Vercel looks for an entrypoint that imports express and default-exports the app.
const app = express();
app.set("trust proxy", config.trustProxy);
app.use(inner);

// On Vercel, Vercel Cron calls /cron/scheduler. Elsewhere, run a normal server with an in-process scheduler.
if (!process.env.VERCEL) {
  app.listen(config.port, () => {
    console.log(`Social Media Planner listening on ${config.publicUrl} (port ${config.port})`);
  });
  setInterval(() => {
    runScheduler(services).catch((e) => console.error("scheduler", e));
  }, 60_000);
}

export default app;
