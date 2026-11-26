import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { createPool } from '../../src/db/pool.js';
import { createTestDatabase, MATCH, type TestDatabase } from '../helpers/database.js';
import { asJson } from '../helpers/app.js';

let database: TestDatabase;
let app: FastifyInstance;

/** A pool pointed at a port nothing listens on: every query fails to connect. */
const unreachable = () =>
  createPool({ connectionString: 'postgres://postgres@127.0.0.1:1/none', max: 1 });

beforeAll(async () => {
  database = await createTestDatabase('outage');
  await database.reset();
});
afterAll(async () => {
  await app?.close();
  await database.drop();
});

describe('when the database is unavailable', () => {
  beforeAll(async () => {
    app = await buildApp({ pool: unreachable(), docsEnabled: false });
    await app.ready();
  });

  it('reports itself not ready', async () => {
    const response = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(response.statusCode).toBe(503);
    expect(asJson<{ status: string }>(response.payload).status).toBe('unavailable');
  });

  it('still reports itself alive', async () => {
    const response = await app.inject({ method: 'GET', url: '/health/live' });
    expect(response.statusCode).toBe(200);
  });

  it('answers reads with 503 and a retry hint', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/matches' });
    expect(response.statusCode).toBe(503);
    expect(response.headers['retry-after']).toBe('1');
    expect(asJson<{ error: { code: string } }>(response.payload).error.code).toBe(
      'STORAGE_UNAVAILABLE',
    );
  });

  it('tells the provider to resend rather than dropping the message', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/provider-a',
      payload: {
        provider: 'provider-a',
        deliveryId: 'd-during-outage',
        occurredAt: '2026-10-22T14:03:11.000Z',
        providerMatchId: MATCH.providerMatchIds['provider-a'],
        snapshot: {
          sequence: 1,
          revision: 1,
          status: 'live',
          innings: 1,
          runs: 0,
          wickets: 0,
          overs: '0.0',
        },
      },
    });
    // Not a 2xx: the provider must retry, and the message is not acknowledged.
    expect(response.statusCode).toBe(503);
  });
});

describe('rate limiting', () => {
  it('limits reads and reports it as a structured error', async () => {
    const limited = await buildApp({
      pool: database.pool,
      docsEnabled: false,
      rateLimitPerMinute: 2,
    });
    await limited.ready();

    const statuses: number[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await limited.inject({ method: 'GET', url: '/api/v1/matches' });
      statuses.push(response.statusCode);
      if (response.statusCode === 429) {
        expect(asJson<{ error: { code: string } }>(response.payload).error.code).toBe(
          'RATE_LIMITED',
        );
      }
    }
    expect(statuses.slice(0, 2)).toEqual([200, 200]);
    expect(statuses).toContain(429);
    await limited.close();
  });
});
