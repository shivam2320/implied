import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import underPressure from '@fastify/under-pressure';
import websocket from '@fastify/websocket';
import swagger from '@fastify/swagger';
import scalar from '@scalar/fastify-api-reference';
import fastifyMetrics from 'fastify-metrics';
import { registerOptionsMetrics } from './options/metrics.js';
import {
  serializerCompiler,
  validatorCompiler,
  jsonSchemaTransform,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';

import { config } from './config/index.js';
import { logger } from './lib/logger.js';
import { AppError } from './lib/errors.js';
import { redis } from './lib/redis.js';

import { authPlugin } from './plugins/auth.js';
import { entitlementsPlugin } from './plugins/entitlements.js';
import { errorHandlerPlugin } from './plugins/errorHandler.js';
import { websocketGateway } from './realtime/ws.gateway.js';

import { systemRoutes } from './api/system.routes.js';
import { marketsRoutes } from './modules/markets/markets.routes.js';
import { assetsRoutes } from './modules/assets/assets.routes.js';
import { narrativesRoutes } from './modules/narratives/narratives.routes.js';
import { volatilityRoutes } from './modules/volatility/volatility.routes.js';
import { insightsRoutes } from './modules/insights/insights.routes.js';
import { holdersRoutes } from './modules/holders/holders.routes.js';
import { optionsRoutes } from './options/options.routes.js';
import { monitorRoutes } from './intelligence/monitors.js';
import { researchRoutes } from './intelligence/research.routes.js';
import { intelligenceRoutes } from './intelligence/routes.js';
import { researchRouteEnabled } from './lib/workload.js';

/**
 * Builds and wires the Fastify application. Kept separate from `server.ts` so it
 * can be imported directly in tests (inject) without binding a port.
 *
 * The return type is intentionally inferred: `withTypeProvider` + a concrete
 * pino logger instance produce a more specific FastifyInstance type than the
 * default generics, and annotating the bare `FastifyInstance` would conflict.
 */
export async function buildApp() {
  const app = Fastify({
    loggerInstance: logger,
    trustProxy: config.server.trustProxy,
    requestTimeout: 15_000,
    disableRequestLogging: config.isProd ? false : true,
    genReqId: (req) => (req.headers['x-request-id'] as string) ?? cryptoRandomId(),
  }).withTypeProvider<ZodTypeProvider>();

  await app.register(errorHandlerPlugin);

  await app.register(fastifyMetrics.default, { endpoint: '/metrics' });
  registerOptionsMetrics(app);

  // ─── Security & hardening ───────────────────────────────────────────────
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, { origin: true });

  // Auth first, so the rate-limiter's keyGenerator can key on the resolved
  // API key (its onRequest hook runs after auth's by registration order).
  await app.register(authPlugin);

  // Tier entitlements (Core/Pro/Institutional) — runs after auth sets req.auth.
  await app.register(entitlementsPlugin);
  app.addHook('onRequest', async req => {
    const route = req.routeOptions.url;
    if (config.researchOnly && route && !researchRouteEnabled(route, (req.params as { asset?: string })?.asset))
      throw new AppError(503, 'CAPABILITY_DISABLED', 'This deployment serves BTC options and Polymarket research only.');
  });

  // Distributed, per-API-key rate limiting backed by Redis.
  await app.register(rateLimit, {
    global: true,
    max: (req) => Math.min(config.rateLimit.max, req.auth?.rateLimitPerMin ?? config.rateLimit.max),
    timeWindow: config.rateLimit.window,
    redis,
    keyGenerator: (req) => req.auth?.keyId ?? req.ip,
    allowList: (req) => req.routeOptions.config?.public === true || req.routeOptions.url === '/metrics',
    errorResponseBuilder: (_req, ctx) => new AppError(ctx.statusCode, 'RATE_LIMITED',
      `Rate limit exceeded, retry in ${Math.ceil(ctx.ttl / 1000)}s`),
  });

  // Backpressure: shed load with 503 when the event loop / memory is saturated.
  await app.register(underPressure, {
    maxEventLoopDelay: 1_000,
    maxHeapUsedBytes: config.maxHeapMb * 1024 * 1024,
    message: 'Service under heavy load',
    retryAfter: 5,
    exposeStatusRoute: { url: '/system/pressure', routeOpts: { config: { public: true } } },
  });

  await app.register(websocket, {
    options: { maxPayload: 64 * 1024 },
  });

  // ─── OpenAPI docs ───────────────────────────────────────────────────────
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Implied API',
        description:
          'Transparent prediction-market and options analytics: observed market data plus documented derived and fitted measurements, without trading recommendations.',
        version: '0.1.0',
      },
      servers: [{ url: `http://localhost:${config.server.port}` }],
      components: {
        securitySchemes: {
          apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' },
        },
      },
      security: [{ apiKey: [] }],
      tags: [
        { name: 'markets', description: 'Normalized prediction markets' },
        { name: 'holders', description: 'Per-outcome holder composition' },
        { name: 'assets', description: 'Per-asset derived analytics' },
        { name: 'narratives', description: 'Aggregated macro narratives' },
        { name: 'volatility', description: 'Implied volatility expectations' },
        { name: 'system', description: 'Health & operations' },
      ],
    },
    transform: jsonSchemaTransform,
  });
  await app.register(scalar, { routePrefix: '/docs' });

  // ─── Realtime websocket gateway ─────────────────────────────────────────
  await app.register(websocketGateway);

  // ─── Routes (versioned under /v1) ───────────────────────────────────────
  await app.register(systemRoutes);
  await app.register(
    async (v1) => {
      // Infrastructure plugins use JSON Schema; application routes use Zod.
      v1.setValidatorCompiler(validatorCompiler);
      v1.setSerializerCompiler(serializerCompiler);
      await v1.register(marketsRoutes);
      await v1.register(holdersRoutes);
      await v1.register(assetsRoutes);
      await v1.register(narrativesRoutes);
      await v1.register(volatilityRoutes);
      await v1.register(insightsRoutes);
      await v1.register(optionsRoutes);
      await v1.register(intelligenceRoutes);
      await v1.register(monitorRoutes);
      await v1.register(researchRoutes);
    },
    { prefix: '/v1' },
  );

  return app;
}

function cryptoRandomId(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}
