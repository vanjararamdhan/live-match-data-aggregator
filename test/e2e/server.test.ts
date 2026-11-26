import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMockProviderB } from '../../mocks/provider-b/server.js';
import { scenarios } from '../../mocks/provider-a/scenarios.js';
import { sendTimeline } from '../../mocks/provider-a/sender.js';
import { loadConfig } from '../../src/config.js';
import { startServer, type RunningServer } from '../../src/server.js';
import { createTestDatabase, type TestDatabase } from '../helpers/database.js';

let database: TestDatabase;
let mock: ReturnType<typeof createMockProviderB>;
let server: RunningServer;
let environment: NodeJS.ProcessEnv;

const MATCH_ID = 'match-e2e';
const PROVIDER_A_MATCH = 'a-match-e2e';
const PROVIDER_B_MATCH = 'b-match-e2e';

const get = async <T>(path: string): Promise<{ status: number; body: T }> => {
  const response = await fetch(`${server.url}${path}`);
  return { status: response.status, body: (await response.json()) as T };
};

beforeAll(async () => {
  // A blank database: startServer must migrate and seed it by itself.
  database = await createTestDatabase('server');
  await database.disconnect();

  mock = createMockProviderB(PROVIDER_B_MATCH);
  await new Promise<void>((resolve) => mock.server.listen(0, '127.0.0.1', resolve));

  environment = {
    DATABASE_URL: database.url,
    HOST: '127.0.0.1',
    PORT: '0',
    LOG_LEVEL: 'silent',
    DOCS_ENABLED: 'true',
    MATCH_ID,
    MATCH_NAME: 'End to end match',
    PROVIDER_A_MATCH_ID: PROVIDER_A_MATCH,
    PROVIDER_B_MATCH_ID: PROVIDER_B_MATCH,
    PRIMARY_PROVIDER: 'provider-a',
    POLL_ENABLED: 'true',
    PROVIDER_B_BASE_URL: `http://127.0.0.1:${(mock.server.address() as AddressInfo).port}`,
    POLL_INTERVAL_MS: '100',
  };
  server = await startServer(loadConfig(environment));
});

afterAll(async () => {
  await server?.close();
  mock.server.closeAllConnections();
  await new Promise((resolve) => mock.server.close(resolve));
  await database.drop();
});

describe('a fully wired server', () => {
  it('migrates and seeds an empty database on start', async () => {
    const { status, body } = await get<{ data: { id: string; status: string }[] }>(
      '/api/v1/matches',
    );
    expect(status).toBe(200);
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({ id: MATCH_ID, status: 'scheduled' });
  });

  it('serves its OpenAPI documentation', async () => {
    const response = await fetch(`${server.url}/docs/json`);
    expect(response.status).toBe(200);
    const document = (await response.json()) as { paths: Record<string, unknown> };
    expect(Object.keys(document.paths)).toContain('/api/v1/matches/{matchId}/score');
  });

  it('ingests the push timeline over real HTTP and serves the result', async () => {
    await sendTimeline(scenarios.full(PROVIDER_A_MATCH), {
      url: `${server.url}/api/v1/webhooks/provider-a`,
    });

    const score = await get<{ data: { status: string; runs: number; source: unknown } }>(
      `/api/v1/matches/${MATCH_ID}/score`,
    );
    expect(score.body.data).toMatchObject({
      status: 'innings_break',
      runs: 100,
      source: { provider: 'provider-a', sequence: 604 },
    });

    const commentary = await get<{ data: { sequence: number; revision: number }[] }>(
      `/api/v1/matches/${MATCH_ID}/commentary`,
    );
    expect(commentary.body.data.map((item) => item.sequence)).toEqual([600, 601, 602, 603]);
    expect(commentary.body.data.find((item) => item.sequence === 602)?.revision).toBe(2);
  });

  it('polls Provider B in the background and records it', async () => {
    const providerB = await waitFor(async () => {
      const { body } = await get<{
        data: { provider: string; score: unknown; polling: unknown }[];
      }>(`/api/v1/matches/${MATCH_ID}/providers`);
      const state = body.data.find((entry) => entry.provider === 'provider-b');
      return state?.score ? state : null;
    });

    expect(providerB.score).toMatchObject({ sequence: 15, runs: 98 });
    expect(providerB.polling).toMatchObject({ consecutiveFailures: 0 });
  });

  it('reports itself ready', async () => {
    const { status, body } = await get<{ status: string }>('/health/ready');
    expect(status).toBe(200);
    expect(body.status).toBe('ok');
  });
});

/**
 * The assignment's restart requirement: a genuine stop and start of the whole
 * process against the same database, read back through the HTTP API.
 * This must run after the ingestion tests above, which provide the data.
 */
describe('restart against the same database', () => {
  it('serves the same score, status and commentary after a full restart', async () => {
    const before = await get<{ data: unknown }>(`/api/v1/matches/${MATCH_ID}/score`);
    const commentaryBefore = await get<{ data: { ballId: string; revision: number }[] }>(
      `/api/v1/matches/${MATCH_ID}/commentary`,
    );
    expect(commentaryBefore.body.data.length).toBeGreaterThan(0);

    // Stop everything this process holds, then start it again from scratch.
    await server.close();
    server = await startServer(loadConfig(environment));

    const after = await get<{ data: unknown }>(`/api/v1/matches/${MATCH_ID}/score`);
    expect(after.status).toBe(200);
    expect(after.body.data).toEqual(before.body.data);

    const commentaryAfter = await get<{ data: { ballId: string; revision: number }[] }>(
      `/api/v1/matches/${MATCH_ID}/commentary`,
    );
    expect(commentaryAfter.body.data).toEqual(commentaryBefore.body.data);
  });

  it('still recognises a delivery id processed before the restart', async () => {
    const [first] = scenarios.full(PROVIDER_A_MATCH);
    const response = await fetch(`${server.url}/api/v1/webhooks/provider-a`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(first!.event),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { status: string } };
    expect(body.data.status).toBe('duplicate');
  });
});

describe('startup failures', () => {
  it('refuses to start when the database cannot be reached', async () => {
    await expect(
      startServer(
        loadConfig({
          DATABASE_URL: 'postgres://postgres@127.0.0.1:1/none',
          HOST: '127.0.0.1',
          PORT: '0',
          LOG_LEVEL: 'silent',
          POLL_ENABLED: 'false',
        }),
      ),
    ).rejects.toThrow();
  }, 40_000);
});

async function waitFor<T>(probe: () => Promise<T | null>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await probe();
    if (result !== null) return result;
    if (Date.now() > deadline) throw new Error('condition was not met in time');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
