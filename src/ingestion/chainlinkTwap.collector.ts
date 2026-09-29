import { config } from '../config/index.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';

const SOURCE = 'polymarket_rtds_chainlink_twap';
const ASSETS = new Set(['BTC', 'ETH', 'SOL', 'XRP', 'DOGE']);
const RETAIN_MS = 7 * 86_400_000;

interface RtdsTwapMessage {
  topic?: string;
  type?: string;
  payload?: {
    symbol?: string;
    value?: number | string;
    full_accuracy_value?: string;
    timestamp?: number;
    window_s?: number;
  };
}

function decimalFromE18(raw: string): string | null {
  try {
    const n = BigInt(raw);
    const negative = n < 0n;
    const abs = negative ? -n : n;
    const whole = abs / 10n ** 18n;
    const fraction = (abs % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
    return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
  } catch {
    return null;
  }
}

export function parseChainlinkTwapMessage(raw: string): {
  asset: string; windowSeconds: number; price: number; exactValue: string; observedAt: Date;
} | null {
  let msg: RtdsTwapMessage;
  try { msg = JSON.parse(raw) as RtdsTwapMessage; } catch { return null; }
  if (msg.type !== 'update' || !msg.topic?.startsWith('crypto_prices_twap_')) return null;
  const payload = msg.payload;
  const asset = payload?.symbol?.split('/')[0]?.toUpperCase();
  const windowSeconds = Number(payload?.window_s);
  const timestamp = Number(payload?.timestamp);
  if (!asset || !ASSETS.has(asset) || ![30, 60].includes(windowSeconds) || !Number.isFinite(timestamp)) return null;
  const exactValue = payload?.full_accuracy_value ? decimalFromE18(payload.full_accuracy_value) : String(payload?.value ?? '');
  const price = Number(exactValue);
  if (!exactValue || !Number.isFinite(price) || price <= 0) return null;
  return { asset, windowSeconds, price, exactValue, observedAt: new Date(timestamp) };
}

async function persist(raw: string): Promise<void> {
  const tick = parseChainlinkTwapMessage(raw);
  if (!tick) return;
  await prisma.referencePriceTick.upsert({
    where: {
      source_asset_windowSeconds_observedAt: {
        source: SOURCE, asset: tick.asset, windowSeconds: tick.windowSeconds, observedAt: tick.observedAt,
      },
    },
    create: { source: SOURCE, ...tick },
    update: { price: tick.price, exactValue: tick.exactValue, receivedAt: new Date() },
  });
  await prisma.market.updateMany({
    where: {
      status: 'OPEN', asset: tick.asset, referenceSource: SOURCE,
      referenceWindowSeconds: tick.windowSeconds, observationStartedAt: tick.observedAt,
      referencePrice: null,
    },
    data: { referencePrice: tick.price, referenceObservedAt: tick.observedAt },
  });
}

/** Long-lived public RTDS collector. RTDS has no snapshot/history/replay. */
export function startChainlinkTwapCollector(): { close(): void } {
  let ws: WebSocket | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  let reconnect: NodeJS.Timeout | null = null;
  let stopped = false;
  let lastCleanup = 0;

  const connect = () => {
    if (stopped) return;
    ws = new WebSocket(config.ingestion.rtdsUrl);
    ws.addEventListener('open', () => {
      ws?.send(JSON.stringify({
        action: 'subscribe',
        subscriptions: [
          { topic: 'crypto_prices_twap_thirty', type: 'update' },
          { topic: 'crypto_prices_twap_sixty', type: 'update' },
        ],
      }));
      heartbeat = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send('PING'), 5_000);
      logger.info('Chainlink TWAP RTDS collector connected');
    });
    ws.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return;
      persist(event.data).catch((err) => logger.warn({ err }, 'failed to persist Chainlink TWAP'));
      if (Date.now() - lastCleanup > 3_600_000) {
        lastCleanup = Date.now();
        prisma.referencePriceTick.deleteMany({ where: { observedAt: { lt: new Date(Date.now() - RETAIN_MS) } } })
          .catch((err) => logger.warn({ err }, 'failed to prune Chainlink TWAP history'));
      }
    });
    const retry = () => {
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = null;
      if (!stopped && !reconnect) reconnect = setTimeout(() => { reconnect = null; connect(); }, 2_000);
    };
    ws.addEventListener('close', retry);
    ws.addEventListener('error', () => {
      logger.warn('Chainlink TWAP RTDS collector connection error');
      ws?.close();
    });
  };
  connect();
  return {
    close() {
      stopped = true;
      if (heartbeat) clearInterval(heartbeat);
      if (reconnect) clearTimeout(reconnect);
      ws?.close();
    },
  };
}
