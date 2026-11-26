import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { TestDatabase } from './database.js';

export async function buildTestApp(database: TestDatabase): Promise<FastifyInstance> {
  const app = await buildApp({
    pool: database.pool,
    docsEnabled: false,
    // High enough that ordinary tests never hit the limiter.
    rateLimitPerMinute: 10_000,
  });
  await app.ready();
  return app;
}

export const asJson = <T>(payload: string): T => JSON.parse(payload) as T;
