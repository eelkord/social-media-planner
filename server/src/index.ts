import { stripeClient } from "./billing/stripe.js";
import { loadConfig } from "./config.js";
import { createApp } from "./http/app.js";
import { runScheduler, type Services } from "./services/app-services.js";
import { MemoryStore } from "./store/memory.js";
import { PostgresStore } from "./store/postgres.js";

const config = loadConfig();
const store = config.databaseUrl ? await PostgresStore.connect(config.databaseUrl) : new MemoryStore();
if (!config.databaseUrl) console.warn("DATABASE_URL not set: using in-memory store (data is lost on restart).");

const services: Services = { store, config };
const stripe = config.stripe.secretKey ? stripeClient(config) : undefined;

createApp(services, { stripe }).listen(config.port, () => {
  console.log(`Social Media Planner listening on ${config.publicUrl} (port ${config.port})`);
});

// Publish due scheduled posts every minute.
setInterval(() => {
  runScheduler(services).catch((e) => console.error("scheduler", e));
}, 60_000);
