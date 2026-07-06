import { Redis } from 'ioredis';
import { config } from '../config/index.js';
import { logger } from './logger.js';

/**
 * Redis connection factory.
 *
 * We keep three logical roles:
 *   - `redis`      : general commands + cache (shared).
 *   - `publisher`  : pub/sub publishes for websocket fanout.
 *   - `subscriber` : a dedicated connection (a subscribed connection cannot run
 *                    normal commands, so it must be separate).
 *
 * BullMQ requires `maxRetriesPerRequest: null`, so its connections are created
 * separately in the queue layer.
 */
function create(role: string): Redis {
  const client = new Redis(config.redisUrl, {
    lazyConnect: false,
    maxRetriesPerRequest: 3,
    retryStrategy: (times) => Math.min(times * 200, 2000),
  });
  client.on('error', (err) => logger.error({ err, role }, 'redis error'));
  client.on('connect', () => logger.debug({ role }, 'redis connected'));
  return client;
}

export const redis = create('cache');
export const publisher = create('publisher');
export const subscriber = create('subscriber');

/** Namespaced cache key helpers — keeps key conventions in one place. */
export const cacheKey = {
  market: (id: string) => `cache:market:${id}`,
  marketsList: (hash: string) => `cache:markets:list:${hash}`,
  asset: (asset: string) => `cache:asset:${asset}`,
  volatility: () => `cache:volatility:all`,
  narratives: () => `cache:narratives:all`,
  signals: (hash: string) => `cache:signals:${hash}`,
  holders: (id: string) => `cache:holders:${id}`,
} as const;

export async function closeRedis(): Promise<void> {
  await Promise.allSettled([redis.quit(), publisher.quit(), subscriber.quit()]);
}
