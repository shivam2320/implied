import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { WebSocket } from '@fastify/websocket';
import { onEvent, startEventSubscriber } from './eventBus.js';
import { RealtimeEvents, type RealtimeEnvelope, type RealtimeEventName } from '../types/domain.js';
import { logger } from '../lib/logger.js';

/**
 * WebSocket streaming gateway.
 *
 * Protocol (JSON text frames):
 *   → { "action": "subscribe",   "channels": ["signal.created"], "assets": ["BTC"] }
 *   → { "action": "unsubscribe", "channels": ["signal.created"] }
 *   → { "action": "ping" }
 *   ← { "event": "welcome", "data": { channels: [...] } }
 *   ← { "event": "market.updated", "data": {...}, "ts": "..." }
 *
 * A single in-process listener fans every bus event out to the subscribed
 * clients (Redis pub/sub already aggregates events across processes), so adding
 * a connection is O(1) and broadcasting is O(connections).
 */

const ALL_CHANNELS: RealtimeEventName[] = Object.values(RealtimeEvents);

interface Subscription {
  socket: WebSocket;
  channels: Set<RealtimeEventName>;
  assets: Set<string> | null; // null = all assets
}

const clients = new Set<Subscription>();

function send(socket: WebSocket, payload: unknown): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload));
}

function matches(sub: Subscription, env: RealtimeEnvelope): boolean {
  if (!sub.channels.has(env.event)) return false;
  if (!sub.assets) return true;
  const data = env.data as { asset?: string; assets?: string[]; affectedAssets?: string[] };
  const evAssets = [data.asset, ...(data.assets ?? []), ...(data.affectedAssets ?? [])].filter(
    Boolean,
  ) as string[];
  if (evAssets.length === 0) return true; // global events always pass
  return evAssets.some((a) => sub.assets!.has(a));
}

export const websocketGateway = fp(async function websocketGateway(app: FastifyInstance) {
  startEventSubscriber();

  // Single global bus listener → fan out to matching clients.
  onEvent('*', (env) => {
    for (const sub of clients) {
      if (matches(sub, env)) send(sub.socket, env);
    }
  });

  // WS auth is commonly negotiated out-of-band; this build leaves the stream
  // open (mark non-public + pass `?apiKey=` to enforce the auth hook instead).
  app.get('/ws/stream', { websocket: true, config: { public: true } }, (connection) => {
    // `connection` is the raw ws WebSocket in @fastify/websocket v11+.
    const socket = connection as unknown as WebSocket;

    const sub: Subscription = {
      socket,
      channels: new Set(ALL_CHANNELS), // default: everything
      assets: null,
    };
    clients.add(sub);

    send(socket, {
      event: 'welcome',
      data: { channels: [...sub.channels], assets: 'all' },
      ts: new Date().toISOString(),
    });

    // Heartbeat so idle proxies don't drop the connection.
    const heartbeat = setInterval(() => {
      if (socket.readyState === socket.OPEN) socket.ping();
    }, 30_000);

    socket.on('message', (raw: Buffer) => {
      let msg: { action?: string; channels?: string[]; assets?: string[] };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return send(socket, { event: 'error', data: { message: 'invalid JSON' } });
      }

      switch (msg.action) {
        case 'subscribe': {
          if (msg.channels?.length) {
            sub.channels = new Set(
              msg.channels.filter((c): c is RealtimeEventName =>
                ALL_CHANNELS.includes(c as RealtimeEventName),
              ),
            );
          }
          sub.assets = msg.assets?.length ? new Set(msg.assets.map((a) => a.toUpperCase())) : null;
          send(socket, {
            event: 'subscribed',
            data: { channels: [...sub.channels], assets: sub.assets ? [...sub.assets] : 'all' },
            ts: new Date().toISOString(),
          });
          break;
        }
        case 'unsubscribe': {
          for (const c of msg.channels ?? []) sub.channels.delete(c as RealtimeEventName);
          send(socket, { event: 'unsubscribed', data: { channels: [...sub.channels] } });
          break;
        }
        case 'ping':
          send(socket, { event: 'pong', data: {}, ts: new Date().toISOString() });
          break;
        default:
          send(socket, { event: 'error', data: { message: `unknown action: ${msg.action}` } });
      }
    });

    const cleanup = () => {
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
    for (const sub of clients) sub.socket.close();
    clients.clear();
  });
});
