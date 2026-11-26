import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMockProviderB } from '../../mocks/provider-b/server.js';
import { scenarios } from '../../mocks/provider-a/scenarios.js';
import { sendTimeline } from '../../mocks/provider-a/sender.js';
import { ProviderBPoller } from '../../src/providers/poller.js';
import { MatchRepository } from '../../src/repositories/match-repository.js';
import { IngestionService } from '../../src/services/ingestion-service.js';
import { asJson, buildTestApp } from '../helpers/app.js';
import { createTestDatabase, MATCH, type TestDatabase } from '../helpers/database.js';

let database: TestDatabase;
let app: FastifyInstance;
let matches: MatchRepository;
let webhookUrl: string;

const PROVIDER_B_MATCH = MATCH.providerMatchIds['provider-b'];
const silentLogger = { warn: () => undefined, info: () => undefined };

beforeAll(async () => {
  database = await createTestDatabase('providers');
  await database.reset();
  app = await buildTestApp(database);
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  webhookUrl = `${address}/api/v1/webhooks/provider-a`;
  matches = new MatchRepository(database.pool);
});
afterAll(async () => {
  await app.close();
  await database.drop();
});
beforeEach(() => database.reset());

const currentScore = async () => (await matches.findById(MATCH.id))?.score ?? null;
const balls = async () =>
  (await matches.listCommentary(MATCH.id, { limit: 100, order: 'asc', after: null })).items;

describe('mock Provider A over real HTTP', () => {
  it('delivers the ordered scenario once each', async () => {
    const results = await sendTimeline(scenarios.ordered(MATCH.providerMatchIds['provider-a']), {
      url: webhookUrl,
    });
    expect(results.every((result) => result.status === 200)).toBe(true);
    expect(await currentScore()).toMatchObject({ sequence: 43 });
    expect(await balls()).toHaveLength(4);
  });

  it('repeats a deliveryId without changing stored state', async () => {
    await sendTimeline(scenarios.duplicate(MATCH.providerMatchIds['provider-a']), {
      url: webhookUrl,
    });
    expect(await balls()).toHaveLength(2);
    const { rows } = await database.pool.query<{ count: string }>(
      'SELECT count(*) FROM push_deliveries',
    );
    expect(rows[0]?.count).toBe('2');
  });

  it('keeps the newer score and still inserts the late ball', async () => {
    await sendTimeline(scenarios['out-of-order'](MATCH.providerMatchIds['provider-a']), {
      url: webhookUrl,
    });
    expect(await currentScore()).toMatchObject({ sequence: 43 });
    expect((await balls()).map((item) => item.sequence)).toEqual([40, 41, 42, 43]);
  });

  it('ignores a delayed older snapshot', async () => {
    await sendTimeline(scenarios['delayed-snapshot'](MATCH.providerMatchIds['provider-a']), {
      url: webhookUrl,
    });
    expect(await currentScore()).toMatchObject({ sequence: 43, runs: 99 });
  });

  it('applies a correction to an earlier ball', async () => {
    await sendTimeline(scenarios.correction(MATCH.providerMatchIds['provider-a']), {
      url: webhookUrl,
    });
    const corrected = (await balls()).find((item) => item.ballId === 'inn1-12.4');
    expect(corrected).toMatchObject({ revision: 2 });
    expect(corrected?.text).toContain('the rope is reached');
  });

  it('produces the same final state every run', async () => {
    const run = async () => {
      await database.reset();
      await sendTimeline(scenarios.full(MATCH.providerMatchIds['provider-a']), { url: webhookUrl });
      return { score: await currentScore(), items: await balls() };
    };
    const first = await run();
    const second = await run();
    expect(second.score).toMatchObject({
      sequence: first.score?.sequence ?? 0,
      runs: first.score?.runs ?? 0,
    });
    expect(second.items.map((i) => [i.ballId, i.revision, i.text])).toEqual(
      first.items.map((i) => [i.ballId, i.revision, i.text]),
    );
  });
});

describe('mock Provider B polling', () => {
  let mock: ReturnType<typeof createMockProviderB>;
  let poller: ProviderBPoller;
  let baseUrl: string;

  beforeEach(async () => {
    mock = createMockProviderB(PROVIDER_B_MATCH);
    await new Promise<void>((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(mock.server.address() as AddressInfo).port}`;
    poller = new ProviderBPoller({
      baseUrl,
      providerMatchId: PROVIDER_B_MATCH,
      intervalMs: 50,
      timeoutMs: 2_000,
      ingestion: new IngestionService(database.pool),
      logger: silentLogger,
    });
  });

  const stopMock = async () => {
    await poller.stop();
    mock.server.closeAllConnections();
    await new Promise((resolve) => mock.server.close(resolve));
  };

  const providerBScore = async () =>
    (await matches.providerStates(MATCH.id)).find((s) => s.provider === 'provider-b')?.score ??
    null;
  const providerBBalls = async () => {
    const { rows } = await database.pool.query<{ count: string }>(
      `SELECT count(*) FROM provider_commentary WHERE provider = 'provider-b'`,
    );
    return Number(rows[0]?.count ?? 0);
  };

  it('ingests the first frame', async () => {
    expect(await poller.pollOnce()).toBe(true);
    expect(await providerBScore()).toMatchObject({ sequence: 15, runs: 98, overs: '12.4' });
    expect(await providerBBalls()).toBe(1);
    await stopMock();
  });

  it('does not duplicate anything when the body is unchanged', async () => {
    await poller.pollOnce();
    mock.goTo(1); // "unchanged"
    await poller.pollOnce();
    await poller.pollOnce();

    expect(await providerBBalls()).toBe(1);
    expect(await providerBScore()).toMatchObject({ sequence: 15 });
    await stopMock();
  });

  it('applies a newer score and a new ball', async () => {
    await poller.pollOnce();
    mock.goTo(2); // newer score
    await poller.pollOnce();
    expect(await providerBScore()).toMatchObject({ sequence: 16, runs: 102 });

    mock.goTo(3); // new commentary item
    await poller.pollOnce();
    expect(await providerBBalls()).toBe(2);
    await stopMock();
  });

  it('ignores a stale response that carries a recent timestamp', async () => {
    mock.goTo(2);
    await poller.pollOnce();
    mock.goTo(4); // stale tuple, fresh asOf
    await poller.pollOnce();

    expect(await providerBScore()).toMatchObject({ sequence: 16, runs: 102 });
    await stopMock();
  });

  it('leaves the last good state in place during a provider error and recovers afterwards', async () => {
    mock.goTo(2);
    await poller.pollOnce();
    const beforeError = await providerBScore();

    mock.goTo(5); // HTTP 503
    expect(await poller.pollOnce()).toBe(false);

    expect(await providerBScore()).toEqual(beforeError);
    const health = poller.getHealth();
    expect(health.consecutiveFailures).toBe(1);
    expect(health.lastError).toContain('503');
    // Reads still work while the provider is failing.
    const response = await app.inject({ method: 'GET', url: `/api/v1/matches/${MATCH.id}/score` });
    expect(response.statusCode).toBe(200);

    mock.goTo(6); // recovery
    expect(await poller.pollOnce()).toBe(true);
    expect(await providerBScore()).toMatchObject({ sequence: 17, wickets: 3 });
    expect(poller.getHealth().consecutiveFailures).toBe(0);
    await stopMock();
  });

  it('applies a commentary correction found in a later poll', async () => {
    mock.goTo(3);
    await poller.pollOnce();
    mock.goTo(6); // ball 12.5 comes back at revision 2
    await poller.pollOnce();

    const { rows } = await database.pool.query<{ revision: number; text: string }>(
      `SELECT revision, text FROM provider_commentary
       WHERE provider = 'provider-b' AND ball_id = 'inn1-12.5'`,
    );
    expect(rows[0]).toMatchObject({ revision: 2 });
    expect(rows[0]?.text).toContain('Edged past backward point');
    await stopMock();
  });

  it('backs off while the provider keeps failing', async () => {
    mock.goTo(5);
    expect(poller.nextDelayMs()).toBe(50);
    await poller.pollOnce();
    const afterOne = poller.nextDelayMs();
    await poller.pollOnce();
    expect(poller.nextDelayMs()).toBeGreaterThan(afterOne);
    await stopMock();
  });

  it('keeps running when the provider is unreachable', async () => {
    mock.server.closeAllConnections();
    await new Promise((resolve) => mock.server.close(resolve));

    expect(await poller.pollOnce()).toBe(false);
    expect(poller.getHealth().consecutiveFailures).toBe(1);
    expect(await providerBScore()).toBeNull();
    await poller.stop();
  });

  it('refuses a response for a different match', async () => {
    const other = createMockProviderB('b-match-other');
    await new Promise<void>((resolve) => other.server.listen(0, '127.0.0.1', resolve));
    const wrong = new ProviderBPoller({
      baseUrl: `http://127.0.0.1:${(other.server.address() as AddressInfo).port}`,
      providerMatchId: PROVIDER_B_MATCH,
      intervalMs: 50,
      timeoutMs: 2_000,
      ingestion: new IngestionService(database.pool),
      logger: silentLogger,
    });

    expect(await wrong.pollOnce()).toBe(false);
    await wrong.stop();
    other.server.closeAllConnections();
    await new Promise((resolve) => other.server.close(resolve));
    await stopMock();
  });

  it('reports polling health through the API', async () => {
    const withHealth = await buildTestApp(database);
    await withHealth.close();

    await poller.pollOnce();
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/matches/${MATCH.id}/providers`,
    });
    expect(response.statusCode).toBe(200);
    expect(
      asJson<{ data: { provider: string; score: unknown }[] }>(response.payload).data.find(
        (p) => p.provider === 'provider-b',
      )?.score,
    ).toMatchObject({ sequence: 15 });
    await stopMock();
  });
});

describe('one client view from two providers', () => {
  it('serves the primary provider even when the other disagrees', async () => {
    const mock = createMockProviderB(PROVIDER_B_MATCH);
    await new Promise<void>((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
    const poller = new ProviderBPoller({
      baseUrl: `http://127.0.0.1:${(mock.server.address() as AddressInfo).port}`,
      providerMatchId: PROVIDER_B_MATCH,
      intervalMs: 50,
      timeoutMs: 2_000,
      ingestion: new IngestionService(database.pool),
      logger: silentLogger,
    });

    await sendTimeline(scenarios.ordered(MATCH.providerMatchIds['provider-a']), {
      url: webhookUrl,
    });
    await poller.pollOnce();

    const response = await app.inject({ method: 'GET', url: `/api/v1/matches/${MATCH.id}/score` });
    const data = asJson<{ data: { runs: number; source: { provider: string } } }>(
      response.payload,
    ).data;
    // Provider A says 99 at sequence 43; Provider B says 98. A is primary.
    expect(data.source.provider).toBe('provider-a');
    expect(data.runs).toBe(99);

    await poller.stop();
    mock.server.closeAllConnections();
    await new Promise((resolve) => mock.server.close(resolve));
  });
});
