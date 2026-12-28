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
  TRUST_PROXY: z.string().default(''),
  OPERATIONS_ENABLED: z.enum(['true', 'false']).default('false').transform(v => v === 'true'),
  CHAINLINK_TWAP_ENABLED: z.enum(['true', 'false']).default('true').transform(v => v === 'true'),
  WORKLOAD_PROFILE: z.enum(['full', 'btc-research']).default('full'),
  HISTORY_RETENTION_DAYS: z.coerce.number().int().min(7).max(3650).default(30),
  RETENTION_ENABLED: z.enum(['true', 'false']).default('false').transform(v => v === 'true'),
  DATABASE_BUDGET_MB: z.coerce.number().int().min(0).default(0),
  MAX_HEAP_MB: z.coerce.number().int().min(64).default(1500),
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

  POLYMARKET_GAMMA_URL: z.string().url().default('https://gamma-api.polymarket.com'),
  POLYMARKET_CLOB_URL: z.string().url().default('https://clob.polymarket.com'),
  BINANCE_API_URL: z.string().url().default('https://api.binance.com'),
  POLYMARKET_RTDS_URL: z.string().url().default('wss://ws-live-data.polymarket.com'),
  // Polymarket "Crypto" tag id — the main price-market fetch.
  POLYMARKET_CRYPTO_TAG_ID: z.coerce.number().int().positive().default(21),
  // Extra Gamma tag ids for event/macro markets (Fed, recession, ETF, …) that
  // feed the narrative engine + market regime. Comma-separated. 100328=Economy,
  // 833=ETF. These live outside the Crypto tag, so we fetch them explicitly.
  POLYMARKET_EVENT_TAG_IDS: z.string().default('100328,833'),
  // Max crypto markets to pull per cycle (Gamma caps a page at 100; we paginate).
  POLYMARKET_MARKET_LIMIT: z.coerce.number().int().positive().max(2000).default(300),
  // Reference spot price feed for the divergence/expected-move engines.
  SPOT_PRICE_URL: z.string().url().default('https://api.coinbase.com/v2/prices'),
  // Polymarket Data API. Its top-100 holder positions are normalized into
  // whale/dolphin/shrimp AUM per outcome for holder analytics.
  HOLDERS_API_URL: z.string().url().default('https://data-api.polymarket.com'),
  // Whether the worker refreshes per-market holder data each ingestion cycle.
  HOLDERS_SYNC_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  // A market's holder data is refetched once it is older than this (holder
  // composition drifts slowly, so we don't hit the service every cycle).
  HOLDERS_TTL_MS: z.coerce.number().int().positive().default(600_000), // 10 min
  // Maximum source-snapshot age allowed to power derived holder measurements.
  HOLDERS_MAX_DATA_AGE_MS: z.coerce.number().int().positive().default(1_800_000), // 30 min
  // Failed attempts retain the last good snapshot and cool down before retrying.
  HOLDERS_ERROR_RETRY_MS: z.coerce.number().int().positive().default(120_000), // 2 min
  // Max markets refreshed per ingestion cycle (rolling, staleness-ordered).
  HOLDERS_SYNC_BATCH: z.coerce.number().int().positive().default(40),
  // Concurrent holder fetches within a sync batch.
  HOLDERS_SYNC_CONCURRENCY: z.coerce.number().int().positive().max(32).default(6),
  INGESTION_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(30_000),
  ANALYTICS_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  OPTIONS_ENABLED: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  OPTIONS_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  OPTIONS_ASSETS: z.string().default('BTC,ETH'),
  DERIVE_API_URL: z.string().url().default('https://api.derive.xyz/v3'),
  DERIBIT_API_URL: z.string().url().default('https://www.deribit.com/api/v2'),
  DELTA_VENUE: z.enum(['india', 'global']).default('india'),
  OPTIONS_USD_ANNUAL_RATE: z.coerce.number().min(-0.1).max(0.5).default(0),

  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  RATE_LIMIT_WINDOW: z.string().default('1 minute'),
});

const parsed = EnvSchema.refine((env) => env.NODE_ENV !== 'production' || !env.AUTH_DISABLED, {
  path: ['AUTH_DISABLED'], message: 'Authentication cannot be disabled in production',
}).safeParse(process.env);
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
  server: { host: env.HOST, port: env.PORT,
    trustProxy: env.TRUST_PROXY ? env.TRUST_PROXY.split(',').map(v => v.trim()).filter(Boolean) : false as const },
  operationsEnabled: env.OPERATIONS_ENABLED,
  researchOnly: env.WORKLOAD_PROFILE === 'btc-research',
  retention: { enabled: env.RETENTION_ENABLED, days: env.HISTORY_RETENTION_DAYS },
  databaseBudgetMb: env.DATABASE_BUDGET_MB,
  maxHeapMb: env.MAX_HEAP_MB,
  logLevel: env.LOG_LEVEL,
  databaseUrl: env.DATABASE_URL,
  redisUrl: env.REDIS_URL,
  auth: {
    disabled: env.AUTH_DISABLED,
    bootstrapKeys: parseBootstrapKeys(env.API_KEYS),
  },
  ingestion: {
    gammaUrl: env.POLYMARKET_GAMMA_URL,
    clobUrl: env.POLYMARKET_CLOB_URL,
    binanceUrl: env.BINANCE_API_URL,
    rtdsUrl: env.POLYMARKET_RTDS_URL,
    chainlinkTwapEnabled: env.CHAINLINK_TWAP_ENABLED && env.WORKLOAD_PROFILE !== 'btc-research',
    cryptoTagId: env.POLYMARKET_CRYPTO_TAG_ID,
    eventTagIds: env.POLYMARKET_EVENT_TAG_IDS.split(',')
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isFinite(n)),
    marketLimit: env.POLYMARKET_MARKET_LIMIT,
    spotPriceUrl: env.SPOT_PRICE_URL,
    pollIntervalMs: env.INGESTION_POLL_INTERVAL_MS,
    analyticsIntervalMs: env.ANALYTICS_INTERVAL_MS,
  },
  holders: {
    apiUrl: env.HOLDERS_API_URL,
    syncEnabled: env.HOLDERS_SYNC_ENABLED && env.WORKLOAD_PROFILE !== 'btc-research',
    ttlMs: env.HOLDERS_TTL_MS,
    maxDataAgeMs: env.HOLDERS_MAX_DATA_AGE_MS,
    errorRetryMs: env.HOLDERS_ERROR_RETRY_MS,
    syncBatch: env.HOLDERS_SYNC_BATCH,
    syncConcurrency: env.HOLDERS_SYNC_CONCURRENCY,
  },
  options: {
    enabled: env.OPTIONS_ENABLED,
    intervalMs: env.OPTIONS_INTERVAL_MS,
    assets: env.WORKLOAD_PROFILE === 'btc-research' ? ['BTC'] : [...new Set(env.OPTIONS_ASSETS.split(',').map((v) => v.trim().toUpperCase()).filter((v) => ['BTC', 'ETH'].includes(v)))],
    deriveUrl: env.DERIVE_API_URL,
    deribitUrl: env.DERIBIT_API_URL,
    deltaVenue: env.DELTA_VENUE,
    deltaUrl: env.DELTA_VENUE === 'india' ? 'https://api.india.delta.exchange' : 'https://api.delta.exchange',
    annualRate: env.OPTIONS_USD_ANNUAL_RATE,
  },
  rateLimit: {
    max: env.RATE_LIMIT_MAX,
    window: env.RATE_LIMIT_WINDOW,
  },
} as const;
