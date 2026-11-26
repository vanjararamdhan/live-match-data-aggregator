import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MatchRepository } from '../../src/repositories/match-repository.js';
import {
  IngestionService,
  UnknownProviderMatchError,
} from '../../src/services/ingestion-service.js';
import { createTestDatabase, MATCH, type TestDatabase } from '../helpers/database.js';
import { ball, delivery, snapshot, update } from '../helpers/fixtures.js';

let database: TestDatabase;
let ingestion: IngestionService;
let matches: MatchRepository;

beforeAll(async () => {
  database = await createTestDatabase('ingest');
});
afterAll(async () => database.drop());

beforeEach(async () => {
  await database.reset();
  ingestion = new IngestionService(database.pool);
  matches = new MatchRepository(database.pool);
});

const storedScore = async () => (await matches.findById(MATCH.id))?.score ?? null;
const storedBalls = async () =>
  (await matches.listCommentary(MATCH.id, 'provider-a', { limit: 100, order: 'asc', after: null }))
    .items;

describe('ordered ingestion', () => {
  it('applies snapshots and balls that arrive in order', async () => {
    await ingestion.ingestPush(
      update({ snapshot: snapshot(1, 1, { runs: 4 }), commentary: [ball('b1', 1, 1)] }),
      delivery('d1'),
    );
    await ingestion.ingestPush(
      update({ snapshot: snapshot(2, 1, { runs: 4, wickets: 1 }), commentary: [ball('b2', 2, 1)] }),
      delivery('d2'),
    );

    expect(await storedScore()).toMatchObject({ sequence: 2, runs: 4, wickets: 1 });
    expect((await storedBalls()).map((item) => item.ballId)).toEqual(['b1', 'b2']);
  });

  it('reports what it applied', async () => {
    const outcome = await ingestion.ingestPush(
      update({ snapshot: snapshot(1, 1), commentary: [ball('b1', 1, 1)] }),
      delivery('d1'),
    );
    expect(outcome).toMatchObject({
      status: 'processed',
      score: 'applied',
      commentary: { received: 1, applied: 1 },
    });
  });
});

describe('duplicate push delivery', () => {
  it('leaves stored state unchanged when the same deliveryId arrives again', async () => {
    const event = update({
      snapshot: snapshot(2, 1, { runs: 4, wickets: 1 }),
      commentary: [ball('b2', 2, 1)],
    });
    await ingestion.ingestPush(event, delivery('d2'));
    const before = await storedScore();

    const repeat = await ingestion.ingestPush(event, delivery('d2'));

    expect(repeat).toMatchObject({ status: 'duplicate', samePayload: true });
    expect(await storedScore()).toEqual(before);
    expect(await storedBalls()).toHaveLength(1);
  });

  it('ignores a reused deliveryId that carries different content', async () => {
    await ingestion.ingestPush(
      update({ snapshot: snapshot(1, 1, { runs: 4 }) }),
      delivery('d1', 'h1'),
    );
    const outcome = await ingestion.ingestPush(
      update({ snapshot: snapshot(9, 1, { runs: 99 }) }),
      delivery('d1', 'h2'),
    );

    expect(outcome).toMatchObject({ status: 'duplicate', samePayload: false });
    expect(await storedScore()).toMatchObject({ sequence: 1, runs: 4 });
  });

  it('applies the same content sent under a new deliveryId', async () => {
    const event = update({ commentary: [ball('b1', 1, 1)] });
    await ingestion.ingestPush(event, delivery('d1'));
    const outcome = await ingestion.ingestPush(event, delivery('d2'));
    // The ball is unchanged, so nothing is rewritten.
    expect(outcome).toMatchObject({ status: 'processed', commentary: { applied: 0 } });
    expect(await storedBalls()).toHaveLength(1);
  });
});

describe('snapshot and revision rules', () => {
  it('keeps the newer score when an older snapshot arrives late, and still stores the late ball', async () => {
    await ingestion.ingestPush(
      update({
        snapshot: snapshot(4, 1, { runs: 10, wickets: 1 }),
        commentary: [ball('b4', 4, 1)],
      }),
      delivery('d4'),
    );
    const outcome = await ingestion.ingestPush(
      update({ snapshot: snapshot(3, 1, { runs: 8, wickets: 1 }), commentary: [ball('b3', 3, 1)] }),
      delivery('d3'),
    );

    expect(outcome).toMatchObject({ score: 'stale', commentary: { applied: 1 } });
    expect(await storedScore()).toMatchObject({ sequence: 4, runs: 10 });
    // Order is by commentary sequence, not arrival time.
    expect((await storedBalls()).map((item) => item.ballId)).toEqual(['b3', 'b4']);
  });

  it.each([
    ['a greater sequence', snapshot(5, 1), true],
    ['a greater revision at the same sequence', snapshot(4, 2), true],
    ['the same tuple', snapshot(4, 1), false],
    ['a lower sequence with a higher revision', snapshot(3, 9), false],
  ])('applies %s: %s', async (_name, incoming, expected) => {
    await ingestion.ingestPush(update({ snapshot: snapshot(4, 1, { runs: 10 }) }), delivery());
    const outcome = await ingestion.ingestPush(update({ snapshot: incoming }), delivery());
    expect(outcome).toMatchObject({ score: expected ? 'applied' : 'stale' });
  });

  it('applies a genuine score correction at the same sequence', async () => {
    await ingestion.ingestPush(update({ snapshot: snapshot(4, 1, { runs: 10 }) }), delivery());
    await ingestion.ingestPush(update({ snapshot: snapshot(4, 2, { runs: 14 }) }), delivery());
    expect(await storedScore()).toMatchObject({ sequence: 4, revision: 2, runs: 14 });
  });
});

describe('commentary corrections', () => {
  it('replaces the text of an existing ball on a higher revision', async () => {
    await ingestion.ingestPush(
      update({ commentary: [ball('b2', 2, 1, { text: 'out' })] }),
      delivery(),
    );
    await ingestion.ingestPush(
      update({ commentary: [ball('b2', 2, 2, { text: 'out, review stays out' })] }),
      delivery(),
    );

    const items = await storedBalls();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ revision: 2, text: 'out, review stays out' });
  });

  it.each([
    ['an equal revision', 2],
    ['a lower revision', 1],
  ])('ignores %s', async (_name, revision) => {
    await ingestion.ingestPush(
      update({ commentary: [ball('b2', 2, 2, { text: 'kept' })] }),
      delivery(),
    );
    await ingestion.ingestPush(
      update({ commentary: [ball('b2', 2, revision, { text: 'ignored' })] }),
      delivery(),
    );
    expect((await storedBalls())[0]).toMatchObject({ revision: 2, text: 'kept' });
  });

  it('corrects a ball without touching the score', async () => {
    await ingestion.ingestPush(update({ snapshot: snapshot(4, 1, { runs: 10 }) }), delivery());
    // Worked example, step 6: a repeated snapshot with a corrected ball.
    const outcome = await ingestion.ingestPush(
      update({ snapshot: snapshot(4, 1, { runs: 10 }), commentary: [ball('b2', 2, 2)] }),
      delivery(),
    );
    expect(outcome).toMatchObject({ score: 'stale', commentary: { applied: 1 } });
    expect(await storedScore()).toMatchObject({ sequence: 4, revision: 1, runs: 10 });
  });

  it('collapses several revisions of one ball in a single batch', async () => {
    const outcome = await ingestion.ingestPoll(
      update({
        provider: 'provider-b',
        commentary: [ball('b1', 1, 1, { text: 'first' }), ball('b1', 1, 3, { text: 'latest' })],
      }),
    );
    expect(outcome.commentary).toEqual({ received: 2, applied: 1 });
  });
});

describe('polling', () => {
  it('does not duplicate balls when the same body is polled repeatedly', async () => {
    const body = update({
      provider: 'provider-b',
      snapshot: snapshot(15, 1, { runs: 98, wickets: 2, overs: '12.4' }),
      commentary: [ball('inn1-12.4', 76, 1)],
    });
    const first = await ingestion.ingestPoll(body);
    const second = await ingestion.ingestPoll(body);
    const third = await ingestion.ingestPoll(body);

    expect(first).toMatchObject({ score: 'applied', commentary: { applied: 1 } });
    for (const outcome of [second, third]) {
      expect(outcome).toMatchObject({ score: 'stale', commentary: { applied: 0 } });
    }
    const { rows } = await database.pool.query<{ count: string }>(
      'SELECT count(*) FROM provider_commentary',
    );
    expect(rows[0]?.count).toBe('1');
  });

  it('ignores a stale response even when its timestamp is recent', async () => {
    const fresh = update({
      provider: 'provider-b',
      snapshot: snapshot(16, 1, { runs: 102, providerTime: '2026-10-22T14:00:20.000Z' }),
    });
    await ingestion.ingestPoll(fresh);

    const stale = update({
      provider: 'provider-b',
      // Older tuple, newer timestamp: the timestamp must not win.
      snapshot: snapshot(15, 1, { runs: 98, providerTime: '2026-10-22T14:00:50.000Z' }),
    });
    expect(await ingestion.ingestPoll(stale)).toMatchObject({ score: 'stale' });

    const { rows } = await database.pool.query<{ sequence: string }>(
      `SELECT sequence FROM provider_scores WHERE provider = 'provider-b'`,
    );
    expect(rows[0]?.sequence).toBe('16');
  });
});

describe('provider isolation', () => {
  it('never compares sequences across providers', async () => {
    await ingestion.ingestPush(update({ snapshot: snapshot(5, 1, { runs: 50 }) }), delivery());
    // Provider B numbers independently; a lower number is not older.
    await ingestion.ingestPoll(
      update({ provider: 'provider-b', snapshot: snapshot(2, 1, { runs: 60 }) }),
    );

    const states = await matches.providerStates(MATCH.id);
    expect(states.find((s) => s.provider === 'provider-a')?.score).toMatchObject({ runs: 50 });
    expect(states.find((s) => s.provider === 'provider-b')?.score).toMatchObject({ runs: 60 });
    // The read API follows the configured primary only.
    expect(await storedScore()).toMatchObject({ runs: 50 });
  });

  it('rejects an unmapped provider match id', async () => {
    await expect(
      ingestion.ingestPush(update({ providerMatchId: 'unknown' }), delivery()),
    ).rejects.toThrow(UnknownProviderMatchError);
  });
});

describe('concurrency', () => {
  it('ends at the newest snapshot however the writes interleave', async () => {
    const sequences = [1, 7, 3, 9, 2, 8, 4, 6, 5];
    await Promise.all(
      sequences.map((sequence) =>
        ingestion.ingestPush(
          update({ snapshot: snapshot(sequence, 1, { runs: sequence * 2 }) }),
          delivery(`c-${sequence}`),
        ),
      ),
    );
    expect(await storedScore()).toMatchObject({ sequence: 9, runs: 18 });
  });

  it('processes the same delivery once when it arrives twice at the same moment', async () => {
    const event = update({ snapshot: snapshot(3, 1), commentary: [ball('b1', 1, 1)] });
    const outcomes = await Promise.all([
      ingestion.ingestPush(event, delivery('race', 'same')),
      ingestion.ingestPush(event, delivery('race', 'same')),
      ingestion.ingestPush(event, delivery('race', 'same')),
    ]);

    expect(outcomes.filter((o) => o.status === 'processed')).toHaveLength(1);
    expect(outcomes.filter((o) => o.status === 'duplicate')).toHaveLength(2);
  });

  it('keeps the highest revision when corrections of one ball race', async () => {
    await Promise.all(
      [3, 1, 4, 2].map((revision) =>
        ingestion.ingestPush(
          update({ commentary: [ball('b1', 1, revision, { text: `r${revision}` })] }),
          delivery(`rev-${revision}`),
        ),
      ),
    );
    expect((await storedBalls())[0]).toMatchObject({ revision: 4, text: 'r4' });
  });
});

// A full process restart through the HTTP API is covered in test/e2e/server.test.ts.
describe('durability', () => {
  it('serves stored data after losing and remaking its connections', async () => {
    await ingestion.ingestPush(
      update({
        snapshot: snapshot(7, 1, { runs: 64, wickets: 3, overs: '9.2', status: 'innings_break' }),
        commentary: [ball('b1', 1, 1, { text: 'kept across restart' })],
      }),
      delivery('before-restart'),
    );

    await database.disconnect();
    const pool = await database.reconnect();
    const afterRestart = new MatchRepository(pool);
    const restarted = new IngestionService(pool);

    const match = await afterRestart.findById(MATCH.id);
    expect(match).toMatchObject({ status: 'innings_break' });
    expect(match?.score).toMatchObject({ sequence: 7, runs: 64, wickets: 3, overs: '9.2' });
    const items = await afterRestart.listCommentary(MATCH.id, 'provider-a', {
      limit: 10,
      order: 'asc',
      after: null,
    });
    expect(items.items[0]?.text).toBe('kept across restart');

    // The idempotency ledger survives too, so retries after a crash stay safe.
    const replay = await restarted.ingestPush(update({ snapshot: snapshot(9, 1) }), {
      deliveryId: 'before-restart',
      payloadHash: 'anything',
    });
    expect(replay.status).toBe('duplicate');
  });
});
