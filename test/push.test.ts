import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { closePool, getPool } from '../src/db';
import { events, scenarios, type PushEvent } from '../mocks/provider-a/scenarios';
import { getCommentary, getScore, push, pushAll, resetDatabase } from './helpers';

const app = createApp();
const { d1, d2, d3, d4, d5, d6, d7 } = events;

beforeEach(resetDatabase);
afterAll(closePool);

const ballIds = async () => (await getCommentary(app)).map((ball) => ball.ballId);
const runsWickets = async () => {
  const score = await getScore(app);
  return `${score.runs}/${score.wickets}`;
};

describe('Provider A push', () => {
  it('follows the worked example from the assignment step by step', async () => {
    await push(app, d1);
    expect(await runsWickets()).toBe('4/0');
    expect(await ballIds()).toEqual(['b1']);

    await push(app, d2);
    expect(await runsWickets()).toBe('4/1');
    expect(await ballIds()).toEqual(['b1', 'b2']);

    const retry = await push(app, d2);
    expect(retry.body.status).toBe('duplicate');
    expect(await runsWickets()).toBe('4/1');
    expect(await ballIds()).toEqual(['b1', 'b2']);

    await push(app, d4);
    expect(await runsWickets()).toBe('10/1');
    expect(await ballIds()).toEqual(['b1', 'b2', 'b4']);

    const late = await push(app, d3);
    expect(late.body.score).toBe('ignored');
    expect(await runsWickets()).toBe('10/1');
    expect(await ballIds()).toEqual(['b1', 'b2', 'b3', 'b4']);

    const correction = await push(app, d5);
    expect(correction.body).toMatchObject({ score: 'ignored', ballsApplied: 1 });
    expect(await runsWickets()).toBe('10/1');
    const balls = await getCommentary(app);
    expect(balls.map((b) => b.ballId)).toEqual(['b1', 'b2', 'b3', 'b4']);
    expect(balls[1]).toMatchObject({ ballId: 'b2', revision: 2, text: 'out, review stays out' });
  });

  it('stores ordered events', async () => {
    await pushAll(app, scenarios.ordered);

    expect(await getScore(app)).toMatchObject({
      status: 'live',
      innings: 1,
      runs: 10,
      wickets: 1,
      overs: '1.1',
      provider: 'provider-a',
    });
    expect(await ballIds()).toEqual(['b1', 'b2', 'b3', 'b4']);
  });

  it('ignores a repeated deliveryId and leaves state unchanged', async () => {
    await pushAll(app, [d1, d2]);
    const scoreBefore = await getScore(app);
    const commentaryBefore = await getCommentary(app);

    const res = await push(app, d2);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deliveryId: 'd2', status: 'duplicate' });
    expect(await getScore(app)).toEqual(scoreBefore);
    expect(await getCommentary(app)).toEqual(commentaryBefore);
  });

  it('keeps the newer score when an older snapshot arrives late, but still stores its ball in order', async () => {
    await pushAll(app, scenarios['out-of-order']); // d1, d2, d4, d3

    expect(await getScore(app)).toMatchObject({ runs: 10, wickets: 1, overs: '1.1' });
    const balls = await getCommentary(app);
    expect(balls.map((b) => [b.ballId, b.sequence])).toEqual([
      ['b1', 1],
      ['b2', 2],
      ['b3', 3],
      ['b4', 4],
    ]);
  });

  it('replaces commentary on a higher revision and ignores an older one afterwards', async () => {
    await pushAll(app, scenarios.correction);
    let b2 = (await getCommentary(app)).find((b) => b.ballId === 'b2');
    expect(b2).toMatchObject({ revision: 2, text: 'out, review stays out' });

    // The original revision 1 arriving again (new deliveryId) must not undo the correction.
    await push(app, { ...d2, deliveryId: 'd2-resent-later' });
    b2 = (await getCommentary(app)).find((b) => b.ballId === 'b2');
    expect(b2).toMatchObject({ revision: 2, text: 'out, review stays out' });
    expect(await ballIds()).toEqual(['b1', 'b2', 'b3', 'b4']);
  });

  it('applies a score correction with the same sequence and a higher revision', async () => {
    await pushAll(app, [d1, d2, d3, d4]);
    const res = await push(app, d6); // (4, 2)

    expect(res.body.score).toBe('applied');
    expect(await runsWickets()).toBe('11/1');
  });

  it('applies a status-only event', async () => {
    await pushAll(app, scenarios.full);

    const score = await getScore(app);
    expect(score.status).toBe('innings_break');
    expect(await runsWickets()).toBe('11/1');
    expect(await ballIds()).toEqual(['b1', 'b2', 'b3', 'b4']);
  });

  it('does not use occurredAt to pick a winner', async () => {
    await push(app, d4);
    // Older tuple (3,1) with a timestamp far in the future.
    const res = await push(app, { ...d3, occurredAt: '2030-01-01T00:00:00.000Z' });

    expect(res.body.score).toBe('ignored');
    expect(await runsWickets()).toBe('10/1');
  });

  it('rejects invalid payloads with 400', async () => {
    const noData = await push(app, { ...d7, snapshot: undefined });
    expect(noData.status).toBe(400);

    const badJson = await request(app)
      .post('/webhooks/provider-a')
      .set('content-type', 'application/json')
      .send('{"provider": ');
    expect(badJson.status).toBe(400);

    const [rows] = await getPool().query('SELECT * FROM deliveries');
    expect(rows).toHaveLength(0);
  });

  it('returns 404 for an unknown provider match id', async () => {
    const res = await push(app, { ...d1, providerMatchId: 'a-match-9999' });
    expect(res.status).toBe(404);
  });
});

describe('concurrent pushes', () => {
  it('processes the same deliveryId only once when it arrives many times at once', async () => {
    const responses = await Promise.all(Array.from({ length: 10 }, () => push(app, d1)));

    const statuses = responses.map((res) => res.body.status);
    expect(statuses.filter((s) => s === 'processed')).toHaveLength(1);
    expect(statuses.filter((s) => s === 'duplicate')).toHaveLength(9);
    expect(await ballIds()).toEqual(['b1']);
  });

  it('ends with the newest snapshot whatever order concurrent updates finish in', async () => {
    const updates: PushEvent[] = [7, 3, 10, 1, 8, 5, 2, 9, 4, 6].map((n) => ({
      ...d1,
      deliveryId: `race-${n}`,
      snapshot: { ...d1.snapshot, sequence: n, runs: n * 10 },
      commentary: undefined,
    }));

    await Promise.all(updates.map((event) => push(app, event)));

    expect(await getScore(app)).toMatchObject({ runs: 100 });
  });

  it('keeps the highest revision when corrections of one ball race', async () => {
    const corrections: PushEvent[] = [3, 1, 4, 2].map((revision) => ({
      ...d1,
      deliveryId: `rev-${revision}`,
      snapshot: undefined,
      commentary: { ...d1.commentary, revision, text: `revision ${revision}` },
    }));

    await Promise.all(corrections.map((event) => push(app, event)));

    expect(await getCommentary(app)).toEqual([
      expect.objectContaining({ ballId: 'b1', revision: 4, text: 'revision 4' }),
    ]);
  });
});
