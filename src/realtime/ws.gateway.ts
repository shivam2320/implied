import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { WebSocket } from '@fastify/websocket';
import { onEvent, startEventSubscriber } from './eventBus.js';
import type { RealtimeEventName } from '../types/domain.js';
import {
  eventMatchesFilter,
  normalizeSubscription,
  PUBLIC_REALTIME_CHANNELS,
  REALTIME_PROTOCOL_VERSION,
} from './protocol.js';
import { logger } from '../lib/logger.js';

/**
 * WebSocket streaming gateway.
 *
 * Protocol (JSON text frames):
 *   → { "action": "subscribe",   "channels": ["market.updated"], "assets": ["BTC"] }
 *   → { "action": "unsubscribe", "channels": ["market.updated"] }
 *   → { "action": "ping" }
 *   ← { "event": "welcome", "data": { available_channels: [...] } }
 *   ← { "event": "market.updated", "data": {...}, "ts": "..." }
 *
 * A single in-process listener fans every bus event out to the subscribed
 * clients (Redis pub/sub already aggregates events across processes), so adding
 * a connection is O(1) and broadcasting is O(connections).
 */

interface Subscription {
  socket: WebSocket;
  channels: Set<RealtimeEventName>;
  assets: Set<string> | null; // null = all assets
  alive: boolean;
  closed: boolean;
}

function send(socket: WebSocket, payload: unknown): boolean {
  if (socket.readyState !== socket.OPEN) return false;
  try {
    socket.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export const websocketGateway = fp(async function websocketGateway(app: FastifyInstance) {
  // Keep client and listener ownership scoped to this Fastify instance. This
  // prevents duplicate fanout after test rebuilds or development hot reloads.
  const clients = new Set<Subscription>();
  startEventSubscriber();

  // Single global bus listener → fan out to matching clients.
  const stopFanout = onEvent('*', (env) => {
    for (const sub of clients) {
      if (eventMatchesFilter(sub, env) && !send(sub.socket, env)) sub.socket.terminate();
    }
  });

  // The stream carries public descriptive invalidations only. Metric values and
  // history remain on authenticated HTTP endpoints.
  app.get('/ws/stream', { websocket: true, config: { public: true } }, (connection) => {
    // `connection` is the raw ws WebSocket in @fastify/websocket v11+.
    const socket = connection as unknown as WebSocket;

    const sub: Subscription = {
      socket,
      channels: new Set(), // explicit subscribe required; never fan out everything
      assets: null,
      alive: true,
      closed: false,
    };
    clients.add(sub);

    send(socket, {
      event: 'welcome',
      data: {
        protocol_version: REALTIME_PROTOCOL_VERSION,
        available_channels: PUBLIC_REALTIME_CHANNELS,
        subscribed_channels: [],
        assets: 'all',
        delivery: 'invalidation_only; refetch authenticated HTTP for metric values',
      },
      ts: new Date().toISOString(),
    });

    // Heartbeat plus liveness check: a peer that misses one complete interval is
    // terminated rather than occupying the fanout set indefinitely.
    const heartbeat = setInterval(() => {
      if (socket.readyState !== socket.OPEN) return;
      if (!sub.alive) return socket.terminate();
      sub.alive = false;
      socket.ping();
    }, 30_000);
    socket.on('pong', () => { sub.alive = true; });

    socket.on('message', (raw: Buffer) => {
      let msg: { action?: string; channels?: unknown; assets?: unknown };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return send(socket, { event: 'error', data: { reason_code: 'invalid_json', message: 'invalid JSON' }, ts: new Date().toISOString() });
      }

      switch (msg.action) {
        case 'subscribe': {
          const normalized = normalizeSubscription(msg);
          if (!normalized.ok) {
            return send(socket, { event: 'error', data: normalized, ts: new Date().toISOString() });
          }
          sub.channels = normalized.channels;
          sub.assets = normalized.assets;
          send(socket, {
            event: 'subscribed',
            data: { channels: [...sub.channels], assets: sub.assets ? [...sub.assets] : 'all' },
            ts: new Date().toISOString(),
          });
          break;
        }
        case 'unsubscribe': {
          if (!Array.isArray(msg.channels)) {
            return send(socket, { event: 'error', data: { reason_code: 'channels_required', message: 'unsubscribe requires a channels array' }, ts: new Date().toISOString() });
          }
          for (const channel of msg.channels) {
            if (typeof channel === 'string' && PUBLIC_REALTIME_CHANNELS.includes(channel as RealtimeEventName)) {
              sub.channels.delete(channel as RealtimeEventName);
            }
          }
          send(socket, { event: 'unsubscribed', data: { channels: [...sub.channels] }, ts: new Date().toISOString() });
          break;
        }
        case 'ping':
          send(socket, { event: 'pong', data: {}, ts: new Date().toISOString() });
          break;
        default:
          send(socket, { event: 'error', data: { reason_code: 'unknown_action', message: `unknown action: ${msg.action}` }, ts: new Date().toISOString() });
      }
    });

    const cleanup = () => {
      if (sub.closed) return;
      sub.closed = true;
      clearInterval(heartbeat);
      clients.delete(sub);
    };
    socket.on('close', cleanup);
    socket.on('error', (err: Error) => {
      logger.debug({ err }, 'ws connection error');
      cleanup();
    });
  });

  app.addHook('onClose', async () => {
    stopFanout();
    for (const sub of clients) sub.socket.close();
    clients.clear();
  });
});
