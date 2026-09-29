import { RealtimeEvents, type RealtimeEnvelope, type RealtimeEventName } from '../types/domain.js';

export const REALTIME_PROTOCOL_VERSION = 1 as const;

/** Complete public realtime contract: descriptive invalidations and measurements only. */
export const PUBLIC_REALTIME_CHANNELS: readonly RealtimeEventName[] = Object.freeze([
  RealtimeEvents.MeasurementsUpdated,
  RealtimeEvents.MarketUpdated,
  RealtimeEvents.VolatilityChanged,
  RealtimeEvents.NarrativeShifted,
  RealtimeEvents.RegimeChanged,
  RealtimeEvents.SurpriseDetected,
  RealtimeEvents.DistributionShifted,
]);

const PUBLIC_CHANNEL_SET = new Set<string>(PUBLIC_REALTIME_CHANNELS);
const ASSET_PATTERN = /^[A-Z0-9]{2,12}$/;

export interface RealtimeFilter {
  channels: ReadonlySet<RealtimeEventName>;
  assets: ReadonlySet<string> | null;
}

export type SubscriptionRequest = { action?: string; channels?: unknown; assets?: unknown };
export type NormalizedSubscription =
  | { ok: true; channels: Set<RealtimeEventName>; assets: Set<string> | null }
  | { ok: false; reason_code: string; message: string };

/** Validate and normalize a replacement subscription; no implicit all-channel default. */
export function normalizeSubscription(request: SubscriptionRequest): NormalizedSubscription {
  if (!Array.isArray(request.channels)) {
    return { ok: false, reason_code: 'channels_required', message: 'subscribe requires a channels array' };
  }
  if (request.channels.length > PUBLIC_REALTIME_CHANNELS.length) {
    return { ok: false, reason_code: 'too_many_channels', message: 'too many channels requested' };
  }
  const channels = new Set<RealtimeEventName>();
  for (const value of request.channels) {
    if (typeof value !== 'string' || !PUBLIC_CHANNEL_SET.has(value)) {
      return { ok: false, reason_code: 'unsupported_channel', message: `unsupported channel: ${String(value)}` };
    }
    channels.add(value as RealtimeEventName);
  }

  if (request.assets != null && !Array.isArray(request.assets)) {
    return { ok: false, reason_code: 'invalid_assets', message: 'assets must be an array' };
  }
  const rawAssets = (request.assets ?? []) as unknown[];
  if (rawAssets.length > 32) {
    return { ok: false, reason_code: 'too_many_assets', message: 'too many assets requested' };
  }
  const assets = new Set<string>();
  for (const value of rawAssets) {
    const asset = typeof value === 'string' ? value.trim().toUpperCase() : '';
    if (!ASSET_PATTERN.test(asset)) {
      return { ok: false, reason_code: 'invalid_asset', message: `invalid asset: ${String(value)}` };
    }
    assets.add(asset);
  }
  return { ok: true, channels, assets: assets.size ? assets : null };
}

export function isRealtimeEnvelope(value: unknown): value is RealtimeEnvelope {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return row.version === REALTIME_PROTOCOL_VERSION
    && typeof row.id === 'string' && row.id.length > 0
    && typeof row.event === 'string' && PUBLIC_CHANNEL_SET.has(row.event)
    && typeof row.ts === 'string' && Number.isFinite(Date.parse(row.ts))
    && row.data != null && typeof row.data === 'object' && !Array.isArray(row.data);
}

export function eventMatchesFilter(filter: RealtimeFilter, envelope: RealtimeEnvelope): boolean {
  if (!filter.channels.has(envelope.event)) return false;
  if (!filter.assets) return true;
  const data = envelope.data as unknown as { asset?: unknown; assets?: unknown; affectedAssets?: unknown };
  const eventAssets = [
    typeof data.asset === 'string' ? data.asset : null,
    ...(Array.isArray(data.assets) ? data.assets : []),
    ...(Array.isArray(data.affectedAssets) ? data.affectedAssets : []),
  ].filter((asset): asset is string => typeof asset === 'string').map((asset) => asset.toUpperCase());
  // Truly global measurements (for example regime changes) remain visible to
  // asset-scoped subscribers; asset-bearing events must match explicitly.
  return eventAssets.length === 0 || eventAssets.some((asset) => filter.assets!.has(asset));
}
