import { bootstrap } from "./bootstrap.js";
import { runScheduler } from "./services/app-services.js";

const { app, services, config } = await bootstrap();

// On Vercel the default export is the request handler and Vercel Cron calls /cron/scheduler.
// Elsewhere, run a normal server with an in-process scheduler.
if (!process.env.VERCEL) {
  app.listen(config.port, () => {
    console.log(`Social Media Planner listening on ${config.publicUrl} (port ${config.port})`);
  });
  setInterval(() => {
    runScheduler(services).catch((e) => console.error("scheduler", e));
  }, 60_000);
}

export default app;
