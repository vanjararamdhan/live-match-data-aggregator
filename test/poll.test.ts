import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { closePool, getPool } from '../src/db';
import { pollOnce, type PollerOptions } from '../src/poller';
import { createProviderB } from '../mocks/provider-b/app';
import { getCommentary, getScore, resetDatabase, setPrimaryProvider } from './helpers';

const app = createApp();
const providerB = createProviderB();
let server: Server;
let options: PollerOptions;

// Mock B timeline steps (see mocks/provider-b/app.ts)
const FIRST_BALL = 0;
const UNCHANGED = 1;
const NEWER = 2;
const STALE = 3;
const ERROR = 4;
const RECOVERED = 5;
const CORRECTION = 6;

beforeAll(async () => {
  server = providerB.app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  options = {
    baseUrl: `http://127.0.0.1:${port}`,
    providerMatchId: 'b-match-1001',
    intervalMs: 1000,
    timeoutMs: 1000,
  };
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await closePool();
});

beforeEach(async () => {
  await resetDatabase();
  // Show provider B through the read API for these tests.
  await setPrimaryProvider('provider-b');
  providerB.control.reset();
});

async function pollStep(step: number) {
  providerB.control.goTo(step);
  return pollOnce(options);
}

describe('Provider B poll', () => {
  it('stores score and commentary from a poll', async () => {
    expect(await pollStep(FIRST_BALL)).toBe(true);

    expect(await getScore(app)).toMatchObject({
      status: 'live',
      runs: 4,
      wickets: 0,
      overs: '0.1',
      provider: 'provider-b',
    });
    expect(await getCommentary(app)).toEqual([expect.objectContaining({ ballId: 'inn1-0.1' })]);
  });

  it('does not duplicate anything when the same response is polled again', async () => {
    await pollStep(FIRST_BALL);
    const scoreBefore = await getScore(app);

    await pollStep(UNCHANGED);
    await pollStep(UNCHANGED);
    await pollStep(UNCHANGED);

    expect(await getScore(app)).toEqual(scoreBefore);
    const [rows] = await getPool().query("SELECT * FROM commentary WHERE provider = 'provider-b'");
    expect(rows).toHaveLength(1);
  });

  it('applies a newer score and a new ball', async () => {
    await pollStep(FIRST_BALL);
    await pollStep(NEWER);

    expect(await getScore(app)).toMatchObject({ runs: 4, wickets: 1, overs: '0.2' });
    expect((await getCommentary(app)).map((b) => b.ballId)).toEqual(['inn1-0.1', 'inn1-0.2']);
  });

  it('ignores a stale response even though its asOf is more recent', async () => {
    await pollStep(NEWER);
    await pollStep(STALE); // tuple (10,1) after (11,1)

    expect(await getScore(app)).toMatchObject({
      runs: 4,
      wickets: 1,
      overs: '0.2',
      providerTime: '2026-10-22T14:00:20.000Z',
    });
  });

  it('keeps the last good state when the provider returns an error', async () => {
    await pollStep(NEWER);
    const scoreBefore = await getScore(app);
    const commentaryBefore = await getCommentary(app);

    expect(await pollStep(ERROR)).toBe(false);

    expect(await getScore(app)).toEqual(scoreBefore);
    expect(await getCommentary(app)).toEqual(commentaryBefore);
  });

  it('keeps the last good state when the provider cannot be reached', async () => {
    await pollStep(NEWER);
    const scoreBefore = await getScore(app);

    const ok = await pollOnce({ ...options, baseUrl: 'http://127.0.0.1:9' });

    expect(ok).toBe(false);
    expect(await getScore(app)).toEqual(scoreBefore);
  });

  it('recovers after an error and applies a correction', async () => {
    await pollStep(NEWER);
    await pollStep(ERROR);
    expect(await pollStep(RECOVERED)).toBe(true);
    await pollStep(CORRECTION);

    expect(await getScore(app)).toMatchObject({ runs: 10, wickets: 1, overs: '0.3' });
    const balls = await getCommentary(app);
    expect(balls.map((b) => b.ballId)).toEqual(['inn1-0.1', 'inn1-0.2', 'inn1-0.3']);
    expect(balls[1]).toMatchObject({
      revision: 2,
      text: expect.stringContaining('Review confirms'),
    });
  });
});
