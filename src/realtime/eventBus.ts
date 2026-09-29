import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { publisher, subscriber } from '../lib/redis.js';
import { logger } from '../lib/logger.js';
import type { RealtimeEnvelope, RealtimeEventName, RealtimeEventPayloadMap } from '../types/domain.js';
import { isRealtimeEnvelope, REALTIME_PROTOCOL_VERSION } from './protocol.js';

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
const seenIds = new Set<string>();
const SEEN_ID_LIMIT = 2_048;

function remember(id: string): boolean {
  if (seenIds.has(id)) return false;
  seenIds.add(id);
  if (seenIds.size > SEEN_ID_LIMIT) seenIds.delete(seenIds.values().next().value!);
  return true;
}

function emitLocal(envelope: RealtimeEnvelope): void {
  if (!remember(envelope.id)) return;
  local.emit(envelope.event, envelope);
  local.emit('*', envelope);
}

/** Begin mirroring Redis pub/sub messages onto the local emitter. Idempotent. */
export function startEventSubscriber(): void {
  if (subscribed) return;
  subscribed = true;
  subscriber.subscribe(CHANNEL).catch((err) => logger.error({ err }, 'failed to subscribe to events'));
  subscriber.on('message', (channel, message) => {
    if (channel !== CHANNEL) return;
    try {
      const envelope: unknown = JSON.parse(message);
      if (!isRealtimeEnvelope(envelope)) {
        logger.warn('dropped invalid realtime envelope');
        return;
      }
      emitLocal(envelope);
    } catch (err) {
      logger.warn({ err }, 'dropped malformed realtime message');
    }
  });
}

/** Publish an event to all processes (and local listeners). */
export async function publishEvent<E extends RealtimeEventName>(event: E, data: RealtimeEventPayloadMap[E]): Promise<void> {
  const envelope: RealtimeEnvelope<E> = {
    version: REALTIME_PROTOCOL_VERSION,
    id: randomUUID(),
    event,
    data,
    ts: new Date().toISOString(),
  };
  // Deliver in-process immediately. The id cache suppresses our Redis echo,
  // while other API processes still receive the published envelope.
  emitLocal(envelope as RealtimeEnvelope);
  try {
    await publisher.publish(CHANNEL, JSON.stringify(envelope));
  } catch (err) {
    logger.error({ err, event }, 'failed to publish event; delivered locally only');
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
