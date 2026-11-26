import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, MATCH, type TestDatabase } from '../helpers/database.js';
import { asJson, buildTestApp } from '../helpers/app.js';

let database: TestDatabase;
let app: FastifyInstance;

const WEBHOOK = '/api/v1/webhooks/provider-a';
const BASE = {
  provider: 'provider-a',
  providerMatchId: MATCH.providerMatchIds['provider-a'],
  occurredAt: '2026-10-22T14:03:11.000Z',
};

const push = (body: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: WEBHOOK, payload: { ...BASE, ...body } });

const score = (sequence: number, revision: number, runs: number, overs: string) => ({
  sequence,
  revision,
  status: 'live',
  innings: 1,
  runs,
  wickets: 2,
  overs,
});

const commentary = (ballId: string, sequence: number, revision: number, text: string) => ({
  ballId,
  sequence,
  revision,
  innings: 1,
  over: 12,
  ball: Number(ballId.split('.').at(-1)),
  text,
});

beforeAll(async () => {
  database = await createTestDatabase('api');
  await database.reset();
  app = await buildTestApp(database);
});
afterAll(async () => {
  await app.close();
  await database.drop();
});
beforeEach(() => database.reset());

describe('webhook', () => {
  it('acknowledges a delivery and reports what it applied', async () => {
    const response = await push({
      deliveryId: 'd-1',
      snapshot: score(42, 1, 98, '12.4'),
      commentary: commentary('inn1-12.4', 42, 1, 'Driven for four.'),
    });

    expect(response.statusCode).toBe(200);
    expect(asJson<{ data: unknown }>(response.payload).data).toEqual({
      deliveryId: 'd-1',
      status: 'processed',
      score: 'applied',
      commentary: { received: 1, applied: 1 },
    });
  });

  it('answers 200 to a retry without changing anything', async () => {
    const event = { deliveryId: 'd-1', snapshot: score(42, 1, 98, '12.4') };
    await push(event);
    const retry = await push(event);

    expect(retry.statusCode).toBe(200);
    expect(asJson<{ data: { status: string } }>(retry.payload).data.status).toBe('duplicate');
  });

  it.each([
    ['neither snapshot nor commentary', {}],
    ['an unknown status', { snapshot: { ...score(1, 1, 0, '0.0'), status: 'delayed' } }],
    ['revision 0', { snapshot: score(1, 0, 0, '0.0') }],
    ['a missing deliveryId', { snapshot: score(1, 1, 0, '0.0'), deliveryId: undefined }],
  ])('rejects an event with %s', async (_name, body) => {
    const response = await push({ deliveryId: 'd-bad', ...body });
    expect(response.statusCode).toBe(400);
    expect(asJson<{ error: { code: string } }>(response.payload).error.code).toBe(
      'VALIDATION_ERROR',
    );
  });

  it('reports an unmapped provider match id as a client error', async () => {
    const response = await push({
      deliveryId: 'd-x',
      providerMatchId: 'a-match-9999',
      snapshot: score(1, 1, 0, '0.0'),
    });
    expect(response.statusCode).toBe(404);
  });
});

describe('read API', () => {
  it('lists matches with a summary score', async () => {
    await push({ deliveryId: 'd-1', snapshot: score(42, 1, 98, '12.4') });
    const response = await app.inject({ method: 'GET', url: '/api/v1/matches' });

    expect(response.statusCode).toBe(200);
    const body = asJson<{ data: { id: string; status: string }[]; meta: { total: number } }>(
      response.payload,
    );
    expect(body.meta.total).toBe(1);
    expect(body.data[0]).toMatchObject({ id: MATCH.id, status: 'live' });
  });

  it('returns the current score with its source', async () => {
    await push({ deliveryId: 'd-1', snapshot: score(42, 1, 98, '12.4') });
    const response = await app.inject({ method: 'GET', url: `/api/v1/matches/${MATCH.id}/score` });

    expect(asJson<{ data: unknown }>(response.payload).data).toMatchObject({
      matchId: MATCH.id,
      status: 'live',
      runs: 98,
      wickets: 2,
      overs: '12.4',
      source: { provider: 'provider-a', sequence: 42, revision: 1 },
    });
  });

  it('serves a match with no score yet', async () => {
    const response = await app.inject({ method: 'GET', url: `/api/v1/matches/${MATCH.id}/score` });
    expect(response.statusCode).toBe(200);
    expect(asJson<{ data: unknown }>(response.payload).data).toMatchObject({
      status: 'scheduled',
      runs: null,
      overs: null,
    });
  });

  it('serves empty commentary before any ball is stored', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/matches/${MATCH.id}/commentary`,
    });
    expect(response.statusCode).toBe(200);
    expect(asJson<{ data: unknown[] }>(response.payload).data).toEqual([]);
  });

  // Lexical ballId order is the exact inverse of sequence order here, so this
  // fails if the query ever orders by ball_id or by arrival instead.
  it('orders commentary by sequence even when ballId order disagrees', async () => {
    // "zz" comes first by sequence but last alphabetically, and "aa" the reverse.
    await push({
      deliveryId: 'd-z',
      commentary: { ...commentary('inn1-12.1', 90, 1, 'first by sequence'), ballId: 'zz-early' },
    });
    await push({
      deliveryId: 'd-a',
      commentary: { ...commentary('inn1-12.1', 91, 1, 'second by sequence'), ballId: 'aa-late' },
    });

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/matches/${MATCH.id}/commentary`,
    });
    const items = asJson<{ data: { ballId: string; sequence: number }[] }>(response.payload).data;
    expect(items.map((item) => item.ballId)).toEqual(['zz-early', 'aa-late']);
    expect(items.map((item) => item.sequence)).toEqual([90, 91]);
  });

  it('orders commentary by sequence, not arrival', async () => {
    await push({ deliveryId: 'd-4', commentary: commentary('inn1-12.6', 44, 1, 'late arrival') });
    await push({ deliveryId: 'd-3', commentary: commentary('inn1-12.5', 43, 1, 'earlier ball') });

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/matches/${MATCH.id}/commentary`,
    });
    const items = asJson<{ data: { sequence: number }[] }>(response.payload).data;
    expect(items.map((item) => item.sequence)).toEqual([43, 44]);
  });

  it('pages commentary with a cursor', async () => {
    for (let index = 1; index <= 5; index += 1) {
      await push({
        deliveryId: `d-${index}`,
        commentary: commentary(`inn1-12.${index}`, 40 + index, 1, `ball ${index}`),
      });
    }

    const first = await app.inject({
      method: 'GET',
      url: `/api/v1/matches/${MATCH.id}/commentary?limit=2`,
    });
    const page = asJson<{ data: { sequence: number }[]; meta: { nextCursor: string } }>(
      first.payload,
    );
    expect(page.data.map((i) => i.sequence)).toEqual([41, 42]);

    const second = await app.inject({
      method: 'GET',
      url: `/api/v1/matches/${MATCH.id}/commentary?limit=2&cursor=${encodeURIComponent(page.meta.nextCursor)}`,
    });
    expect(
      asJson<{ data: { sequence: number }[] }>(second.payload).data.map((i) => i.sequence),
    ).toEqual([43, 44]);
  });

  it('rejects a malformed cursor', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/matches/${MATCH.id}/commentary?cursor=not-a-cursor`,
    });
    expect(response.statusCode).toBe(400);
    expect(asJson<{ error: { code: string } }>(response.payload).error.code).toBe('INVALID_CURSOR');
  });

  it.each([
    ['an unknown match', `/api/v1/matches/does-not-exist`],
    ["an unknown match's score", `/api/v1/matches/does-not-exist/score`],
    ["an unknown match's commentary", `/api/v1/matches/does-not-exist/commentary`],
  ])('answers 404 for %s', async (_name, url) => {
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(404);
    expect(asJson<{ error: { code: string } }>(response.payload).error.code).toBe(
      'MATCH_NOT_FOUND',
    );
  });

  it('rejects invalid query parameters', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/matches?limit=500' });
    expect(response.statusCode).toBe(400);
  });

  it('shows both providers side by side', async () => {
    await push({ deliveryId: 'd-1', snapshot: score(42, 1, 98, '12.4') });
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/matches/${MATCH.id}/providers`,
    });

    const data = asJson<{ data: { provider: string; isPrimary: boolean; score: unknown }[] }>(
      response.payload,
    ).data;
    expect(data).toHaveLength(2);
    expect(data.find((p) => p.provider === 'provider-a')).toMatchObject({ isPrimary: true });
    expect(data.find((p) => p.provider === 'provider-b')).toMatchObject({
      isPrimary: false,
      score: null,
    });
  });

  it('tells clients not to serve a live score from cache', async () => {
    const response = await app.inject({ method: 'GET', url: `/api/v1/matches/${MATCH.id}` });
    expect(response.headers['cache-control']).toBe('no-cache');
  });

  it('answers an unknown route with a structured error', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/nope' });
    expect(response.statusCode).toBe(404);
    expect(asJson<{ error: { code: string } }>(response.payload).error.code).toBe(
      'ROUTE_NOT_FOUND',
    );
  });
});

describe('health', () => {
  it('reports liveness and readiness', async () => {
    for (const url of ['/health/live', '/health/ready']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(200);
      expect(asJson<{ status: string }>(response.payload).status).toBe('ok');
    }
  });
});
