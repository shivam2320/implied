import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { ApiKeyTier } from '@prisma/client';
import { config } from '../config/index.js';
import { ForbiddenError } from '../lib/errors.js';

/**
 * Tiered entitlements.
 *
 * Routes declare a minimum plan via `{ config: { tier: 'PRO' } }`. Untiered
 * routes are Core (any authenticated key). This hook runs after the auth plugin
 * has populated `request.auth`, and 403s when the key's tier is insufficient.
 *
 *   Core (FREE)         → expected price, sentiment, volatility, tail risk, narratives, markets
 *   Pro (PRO)           → repricing, distribution shift, cliffs, skew, levels
 *   Institutional       → smart money, regime, surprises, contagion, signal performance
 */
const RANK: Record<ApiKeyTier, number> = { FREE: 0, PRO: 1, INSTITUTIONAL: 2 };

export const entitlementsPlugin = fp(async function entitlementsPlugin(app: FastifyInstance) {
  app.addHook('onRequest', async (req) => {
    const required = req.routeOptions.config?.tier;
    if (!required) return; // Core / untiered
    if (config.auth.disabled) return; // local hacking
    if (req.routeOptions.config?.public) return;

    const tier = req.auth?.tier;
    if (!tier || RANK[tier] < RANK[required]) {
      throw new ForbiddenError(`This endpoint requires the ${required} plan`, {
        requiredTier: required,
        yourTier: tier ?? null,
      });
    }
  });
});
