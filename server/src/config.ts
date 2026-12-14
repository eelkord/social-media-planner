export interface Config {
  port: number;
  publicUrl: string;
  /** Express "trust proxy" setting: number of proxy hops in front of the app (needed for rate limiting behind a load balancer). */
  trustProxy: number | false;
  databaseUrl?: string;
  /** Shared secret for /cron/* endpoints. Vercel Cron sends it as a Bearer token. */
  cronSecret?: string;
  tokenEncryptionKey: string;
  stripe: { secretKey?: string; webhookSecret?: string; pricePro?: string; priceCompany?: string };
  meta: { appId?: string; appSecret?: string; webhookVerifyToken?: string; graphVersion: string };
  instagram: { appId?: string; appSecret?: string };
  google: { clientId?: string; clientSecret?: string };
  tiktok: { clientKey?: string; clientSecret?: string };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const tokenEncryptionKey = env.TOKEN_ENCRYPTION_KEY;
  if (!tokenEncryptionKey) throw new Error("TOKEN_ENCRYPTION_KEY is required (openssl rand -base64 32)");
  return {
    port: Number(env.PORT ?? 3000),
    publicUrl: (env.PUBLIC_URL ?? (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000")).replace(/\/$/, ""),
    trustProxy: env.TRUST_PROXY ? Number(env.TRUST_PROXY) : env.VERCEL ? 1 : false,
    databaseUrl: env.DATABASE_URL,
    cronSecret: env.CRON_SECRET,
    tokenEncryptionKey,
    stripe: {
      secretKey: env.STRIPE_SECRET_KEY,
      webhookSecret: env.STRIPE_WEBHOOK_SECRET,
      pricePro: env.STRIPE_PRICE_PRO,
      priceCompany: env.STRIPE_PRICE_COMPANY,
    },
    meta: {
      appId: env.META_APP_ID,
      appSecret: env.META_APP_SECRET,
      webhookVerifyToken: env.META_WEBHOOK_VERIFY_TOKEN,
      graphVersion: env.META_GRAPH_VERSION ?? "v24.0",
    },
    instagram: { appId: env.INSTAGRAM_APP_ID, appSecret: env.INSTAGRAM_APP_SECRET },
    google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
    tiktok: { clientKey: env.TIKTOK_CLIENT_KEY, clientSecret: env.TIKTOK_CLIENT_SECRET },
  };
}
