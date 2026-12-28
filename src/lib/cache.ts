import { redis } from './redis.js';

/**
 * Small read-through cache helper around Redis. JSON-encodes values and applies
 * a TTL. On any Redis hiccup it transparently falls back to the producer so the
 * API degrades gracefully rather than failing.
 */
export async function cached<T>(
  key: string,
  ttlSeconds: number,
  producer: () => Promise<T>,
): Promise<T> {
  try {
    const hit = await redis.get(key);
    if (hit) return JSON.parse(hit) as T;
  } catch {
    // ignore cache read failure — fall through to producer
  }

  const value = await producer();

  try {
    await redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  } catch {
    // ignore cache write failure
  }
  return value;
}

/** Stable short hash for building cache keys from query params. */
export function hashParams(obj: Record<string, unknown>): string {
  const json = JSON.stringify(obj, Object.keys(obj).sort());
  let h = 0;
  for (let i = 0; i < json.length; i++) {
    h = (Math.imul(31, h) + json.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}

export async function invalidate(prefix: string): Promise<void> {
  const stream = redis.scanStream({ match: `${prefix}*`, count: 200 });
  for await (const keys of stream) {
    // Bound client memory and let Redis reclaim large values off its main thread.
    if (keys.length) await redis.unlink(...keys as string[]);
  }
}
