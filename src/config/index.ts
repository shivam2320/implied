import 'dotenv/config';
import { z } from 'zod';

/**
 * Centralized, validated configuration. Fails fast at boot if the environment
 * is misconfigured rather than surfacing cryptic runtime errors later.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  API_KEYS: z.string().default(''),
  AUTH_DISABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  INGESTION_SOURCE: z.enum(['mock', 'real']).default('mock'),
  POLYMARKET_GAMMA_URL: z.string().url().default('https://gamma-api.polymarket.com'),
  POLYMARKET_CLOB_URL: z.string().url().default('https://clob.polymarket.com'),
  INGESTION_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(30_000),
  ANALYTICS_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),

  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  RATE_LIMIT_WINDOW: z.string().default('1 minute'),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('❌ Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const env = parsed.data;

/** Parse `API_KEYS="key:tier,key2"` into structured bootstrap keys. */
function parseBootstrapKeys(raw: string) {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const [key, tier = 'free'] = entry.split(':');
      return { key: key!, tier: tier.toUpperCase() as 'FREE' | 'PRO' | 'INSTITUTIONAL' };
    });
}

export const config = {
  env: env.NODE_ENV,
  isProd: env.NODE_ENV === 'production',
  server: { host: env.HOST, port: env.PORT },
  logLevel: env.LOG_LEVEL,
  databaseUrl: env.DATABASE_URL,
  redisUrl: env.REDIS_URL,
  auth: {
    disabled: env.AUTH_DISABLED,
    bootstrapKeys: parseBootstrapKeys(env.API_KEYS),
  },
  ingestion: {
    source: env.INGESTION_SOURCE,
    gammaUrl: env.POLYMARKET_GAMMA_URL,
    clobUrl: env.POLYMARKET_CLOB_URL,
    pollIntervalMs: env.INGESTION_POLL_INTERVAL_MS,
    analyticsIntervalMs: env.ANALYTICS_INTERVAL_MS,
  },
  rateLimit: {
    max: env.RATE_LIMIT_MAX,
    window: env.RATE_LIMIT_WINDOW,
  },
} as const;

export type AppConfig = typeof config;
