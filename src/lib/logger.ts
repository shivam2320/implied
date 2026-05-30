import { pino } from 'pino';
import { config } from '../config/index.js';

/**
 * Single structured logger instance shared across the process (workers, scripts,
 * and the API). Fastify is configured to reuse this so logs are uniform.
 */
export const logger = pino({
  level: config.logLevel,
  base: { service: 'implied' },
  transport: config.isProd
    ? undefined
    : {
        target: 'pino-pretty',
        options: { colorize: true, translateTime: 'SYS:HH:MM:ss.l', ignore: 'pid,hostname' },
      },
});

export type Logger = typeof logger;
