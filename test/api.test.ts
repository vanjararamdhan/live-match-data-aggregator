import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { closePool, getPool, setupDatabase } from '../src/db';
import { ingestPoll } from '../src/services/ingest';
import { events, scenarios } from '../mocks/provider-a/scenarios';
import {
  getCommentary,
  getScore,
  MATCH_ID,
  pushAll,
  resetDatabase,
  setPrimaryProvider,
} from './helpers';

const app = createApp();

beforeEach(resetDatabase);
afterAll(closePool);

describe('read API', () => {
  it('lists the match as scheduled before any data arrives', async () => {
    const res = await request(app).get('/matches');

    expect(res.status).toBe(200);
    expect(res.body.matches).toEqual([
      expect.objectContaining({ id: MATCH_ID, status: 'scheduled', score: null }),
    ]);
  });

  it('returns null score fields and empty commentary before any data arrives', async () => {
    expect(await getScore(app)).toMatchObject({ status: 'scheduled', runs: null, overs: null });
    expect(await getCommentary(app)).toEqual([]);
  });

  it('returns one match with its score', async () => {
    await pushAll(app, [events.d1, events.d2]);
    const res = await request(app).get(`/matches/${MATCH_ID}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: MATCH_ID,
      status: 'live',
      primaryProvider: 'provider-a',
      score: { innings: 1, runs: 4, wickets: 1, overs: '0.5', sequence: 2, revision: 1 },
    });
  });

  it('returns 404 for an unknown match', async () => {
    for (const path of ['', '/score', '/commentary']) {
      const res = await request(app).get(`/matches/nope${path}`);
      expect(res.status).toBe(404);
    }
  });
});

describe('provider precedence', () => {
  it('shows only the primary provider and never mixes the two', async () => {
    await pushAll(app, [events.d1, events.d2]); // provider A: 4/1, sequence 2
    await ingestPoll({
      provider: 'provider-b',
      providerMatchId: 'b-match-1001',
      snapshot: {
        sequence: 500, // much higher, but B's numbers are not comparable with A's
        revision: 1,
        status: 'live',
        innings: 1,
        runs: 7,
        wickets: 0,
        overs: '0.6',
        providerTime: null,
      },
      balls: [],
    });

    expect(await getScore(app)).toMatchObject({ runs: 4, wickets: 1, provider: 'provider-a' });

    await setPrimaryProvider('provider-b');
    expect(await getScore(app)).toMatchObject({ runs: 7, wickets: 0, provider: 'provider-b' });
    expect(await getCommentary(app)).toEqual([]);
  });
});

describe('restart', () => {
  it('serves the same score, status and commentary after reconnecting to the same database', async () => {
    await pushAll(app, scenarios.full);
    const scoreBefore = await getScore(app);
    const commentaryBefore = await getCommentary(app);

    // Simulate a restart: drop every connection, then start up the way index.ts does.
    await closePool();
    await setupDatabase();
    const restarted = createApp();

    expect(await getScore(restarted)).toEqual(scoreBefore);
    expect(await getCommentary(restarted)).toEqual(commentaryBefore);
    expect(scoreBefore).toMatchObject({ status: 'innings_break', runs: 11, wickets: 1 });

    // Replaying every delivery after the restart changes nothing.
    for (const event of scenarios.full) {
      const res = await request(restarted).post('/webhooks/provider-a').send(event);
      expect(res.body.status).toBe('duplicate');
    }
    expect(await getCommentary(restarted)).toEqual(commentaryBefore);

    const [rows] = await getPool().query('SELECT COUNT(*) AS n FROM deliveries');
    expect(rows).toEqual([{ n: 7 }]);
  });
});
