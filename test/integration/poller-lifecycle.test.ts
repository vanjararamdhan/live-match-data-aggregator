import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMockProviderB } from '../../mocks/provider-b/server.js';
import { ProviderBPoller } from '../../src/providers/poller.js';
import { IngestionService } from '../../src/services/ingestion-service.js';
import { createTestDatabase, MATCH, type TestDatabase } from '../helpers/database.js';

let database: TestDatabase;
let mock: ReturnType<typeof createMockProviderB>;
let baseUrl: string;

const logger = { warn: () => undefined, info: () => undefined };

const build = (overrides: { intervalMs?: number; baseUrl?: string } = {}) =>
  new ProviderBPoller({
    baseUrl: overrides.baseUrl ?? baseUrl,
    providerMatchId: MATCH.providerMatchIds['provider-b'],
    intervalMs: overrides.intervalMs ?? 50,
    timeoutMs: 1_000,
    ingestion: new IngestionService(database.pool),
    logger,
  });

beforeAll(async () => {
  database = await createTestDatabase('poller');
  await database.reset();
  mock = createMockProviderB(MATCH.providerMatchIds['provider-b']);
  await new Promise<void>((resolve) => mock.server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(mock.server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  mock.server.closeAllConnections();
  await new Promise((resolve) => mock.server.close(resolve));
  await database.drop();
});

describe('poller lifecycle', () => {
  it('polls repeatedly once started, and stops cleanly', async () => {
    const poller = build();
    poller.start();
    poller.start(); // starting twice must not create a second timer

    await waitFor(() => poller.getHealth().lastSuccessAt !== null);
    await poller.stop();

    const afterStop = poller.getHealth().lastSuccessAt;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(poller.getHealth().lastSuccessAt).toBe(afterStop);
  });

  it('can be restarted after stopping', async () => {
    const poller = build();
    poller.start();
    await waitFor(() => poller.getHealth().lastSuccessAt !== null);
    await poller.stop();

    poller.start();
    const previous = poller.getHealth().lastSuccessAt;
    await waitFor(() => poller.getHealth().lastSuccessAt !== previous);
    await poller.stop();
  });

  it('stops without error while a request is in flight', async () => {
    const poller = build();
    poller.start();
    await expect(poller.stop()).resolves.toBeUndefined();
  });

  it('tolerates a trailing slash in the base URL', async () => {
    const poller = build({ baseUrl: `${baseUrl}/` });
    expect(await poller.pollOnce()).toBe(true);
    await poller.stop();
  });

  it('caps its backoff', async () => {
    const poller = build({ baseUrl: 'http://127.0.0.1:1', intervalMs: 1_000 });
    for (let attempt = 0; attempt < 12; attempt += 1) await poller.pollOnce();
    expect(poller.getHealth().consecutiveFailures).toBe(12);
    expect(poller.nextDelayMs()).toBeLessThanOrEqual(30_000);
    await poller.stop();
  });
});

async function waitFor(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition was not met in time');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
