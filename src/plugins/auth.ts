import type { FastifyInstance, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { config } from '../config/index.js';
import { prisma } from '../lib/prisma.js';
import { sha256, safeEqual } from '../lib/crypto.js';
import { UnauthorizedError } from '../lib/errors.js';
import type { ApiKeyTier } from '@prisma/client';

/**
 * API-key authentication.
 *
 * A key may be supplied via the `x-api-key` header or `Authorization: Bearer`.
 * Resolution order:
 *   1. Bootstrap keys from `API_KEYS` env (great for local/dev).
 *   2. Persisted `ApiKey` rows (hashed). Per-key rate limits live here.
 *
 * The resolved identity is attached to `request.auth` for downstream use
 * (rate-limit keying, audit logging, tiering). Public routes opt out via the
 * route config flag `{ config: { public: true } }`.
 */

export interface AuthContext {
  keyId: string;
  tier: ApiKeyTier;
  rateLimitPerMin: number;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
  interface FastifyContextConfig {
    public?: boolean;
    tier?: ApiKeyTier;
  }
}

function extractKey(req: FastifyRequest): string | null {
  const header = req.headers['x-api-key'];
  if (typeof header === 'string' && header.length > 0) return header;
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return auth.slice(7).trim();
  return null;
}

async function resolveKey(raw: string): Promise<AuthContext | null> {
  // 1. bootstrap keys (constant-time compared)
  for (const bk of config.auth.bootstrapKeys) {
    if (safeEqual(raw, bk.key)) {
      return { keyId: `bootstrap:${bk.tier}`, tier: bk.tier, rateLimitPerMin: 600 };
    }
  }
  // 2. DB-backed keys
  const row = await prisma.apiKey.findUnique({ where: { keyHash: sha256(raw) } });
  if (row && row.active && !row.revokedAt && (!row.expiresAt || row.expiresAt > new Date())) {
    // Approximate activity at minute resolution, without caching revocation.
    const cutoff = new Date(Date.now() - 60_000);
    if (!row.lastUsedAt || row.lastUsedAt < cutoff) {
      prisma.apiKey.updateMany({
        where: { id: row.id, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: cutoff } }] },
        data: { lastUsedAt: new Date() },
      }).catch(() => undefined);
    }
    return { keyId: row.id, tier: row.tier, rateLimitPerMin: row.rateLimitPerMin };
  }
  return null;
}

export const authPlugin = fp(async function authPlugin(app: FastifyInstance) {
  app.decorateRequest('auth', undefined);

  app.addHook('onRequest', async (req) => {
    if (config.auth.disabled) {
      req.auth = { keyId: 'auth-disabled', tier: 'INSTITUTIONAL', rateLimitPerMin: 100_000 };
      return;
    }
    if (req.routeOptions.config?.public || req.routeOptions.url === '/metrics') return;

    const raw = extractKey(req);
    if (!raw) throw new UnauthorizedError();

    const ctx = await resolveKey(raw);
    if (!ctx) throw new UnauthorizedError();
    req.auth = ctx;
  });
});
