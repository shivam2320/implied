import { EventEmitter } from 'node:events';
import { publisher, subscriber } from '../lib/redis.js';
import { logger } from '../lib/logger.js';
import type { RealtimeEnvelope, RealtimeEventName } from '../types/domain.js';

/**
 * Cross-process event bus.
 *
 * Producers (workers) and consumers (API websocket gateway) usually run in
 * different processes, so events are fanned out through a single Redis pub/sub
 * channel. Every process also has a local `EventEmitter` mirror, so a single
 * combined deployment still works without a Redis round-trip for local
 * listeners. The websocket gateway subscribes to the local emitter, which is fed
 * by the Redis subscription.
 */
const CHANNEL = 'implied:events';

const local = new EventEmitter();
local.setMaxListeners(0);

let subscribed = false;

/** Begin mirroring Redis pub/sub messages onto the local emitter. Idempotent. */
export function startEventSubscriber(): void {
  if (subscribed) return;
  subscribed = true;
  subscriber.subscribe(CHANNEL).catch((err) => logger.error({ err }, 'failed to subscribe to events'));
  subscriber.on('message', (channel, message) => {
    if (channel !== CHANNEL) return;
    try {
      const envelope = JSON.parse(message) as RealtimeEnvelope;
      local.emit(envelope.event, envelope);
      local.emit('*', envelope);
    } catch (err) {
      logger.warn({ err }, 'dropped malformed realtime message');
    }
  });
}

/** Publish an event to all processes (and local listeners). */
export async function publishEvent<T>(event: RealtimeEventName, data: T): Promise<void> {
  const envelope: RealtimeEnvelope<T> = { event, data, ts: new Date().toISOString() };
  try {
    await publisher.publish(CHANNEL, JSON.stringify(envelope));
  } catch (err) {
    logger.error({ err, event }, 'failed to publish event; emitting locally only');
    local.emit(event, envelope);
    local.emit('*', envelope);
  }
}

/** Subscribe to a specific event (or '*' for all) on the local mirror. */
export function onEvent(
  event: RealtimeEventName | '*',
  handler: (envelope: RealtimeEnvelope) => void,
): () => void {
  local.on(event, handler);
  return () => local.off(event, handler);
}
