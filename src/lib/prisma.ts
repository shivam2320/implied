import { PrismaClient } from '@prisma/client';
import { config } from '../config/index.js';

/**
 * Process-wide Prisma client. A module-level singleton avoids exhausting the
 * Postgres connection pool when modules are re-imported (and during dev HMR).
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: config.isProd ? ['warn', 'error'] : ['warn', 'error'],
  });

if (!config.isProd) globalForPrisma.prisma = prisma;

export type Db = PrismaClient;
