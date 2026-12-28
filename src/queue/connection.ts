import type { ConnectionOptions } from 'bullmq';
import { config } from '../config/index.js';

/**
 * Shared BullMQ connection options.
 *
 * We hand BullMQ a plain options object (rather than a pre-built ioredis
 * instance) so it manages its own connections — the recommended pattern, and it
 * also sidesteps type drift between the app's ioredis and BullMQ's bundled copy.
 * `maxRetriesPerRequest: null` is mandatory for BullMQ's blocking commands.
 */
function fromUrl(url: string): ConnectionOptions {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    ...(u.username ? { username: decodeURIComponent(u.username) } : {}),
    ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
    ...(u.pathname && u.pathname.length > 1 ? { db: Number(u.pathname.slice(1)) } : {}),
    ...(u.protocol === 'rediss:' ? { tls: {} } : {}),
    maxRetriesPerRequest: null,
  };
}

export const bullConnection: ConnectionOptions = fromUrl(config.redisUrl);

// BullMQ disallows ':' in queue names (it is the internal key separator).
export const QUEUE_NAMES = {
  ingestion: 'implied-ingestion',
  analytics: 'implied-analytics',
  options: 'implied-options',
} as const;
