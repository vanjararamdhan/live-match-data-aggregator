import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { withTransaction } from '../db';
import { HttpError } from '../errors';
import type { Ball, ProviderUpdate, Snapshot } from '../types';

export interface IngestResult {
  score: 'applied' | 'ignored' | 'none';
  ballsApplied: number;
}

export type PushResult = { duplicate: true } | ({ duplicate: false } & IngestResult);

interface Version {
  sequence: number;
  revision: number;
}

// (sequence, revision) compared like a tuple: sequence first, then revision.
// (5,1) > (4,9), (4,2) > (4,1), and (4,1) is not newer than (4,1).
export function isNewer(incoming: Version, stored: Version | null): boolean {
  if (!stored) return true;
  if (incoming.sequence !== stored.sequence) return incoming.sequence > stored.sequence;
  return incoming.revision > stored.revision;
}

// Push path. Each deliveryId is applied at most once. The delivery record and
// the data are written in the same transaction, so after a crash either both
// are saved or neither is, and the provider's retry does the right thing.
export async function ingestPush(update: ProviderUpdate, deliveryId: string): Promise<PushResult> {
  return withTransaction(async (conn) => {
    const matchId = await lockMatch(conn, update);

    const [seen] = await conn.query<RowDataPacket[]>(
      'SELECT 1 FROM deliveries WHERE provider = ? AND delivery_id = ?',
      [update.provider, deliveryId],
    );
    if (seen.length > 0) {
      return { duplicate: true };
    }
    await conn.query('INSERT INTO deliveries (provider, delivery_id, match_id) VALUES (?, ?, ?)', [
      update.provider,
      deliveryId,
      matchId,
    ]);

    const result = await applyUpdate(conn, matchId, update);
    return { duplicate: false, ...result };
  });
}

// Poll path. There is no message id here; the version checks alone make a
// repeated or stale poll response harmless.
export async function ingestPoll(update: ProviderUpdate): Promise<IngestResult> {
  return withTransaction(async (conn) => {
    const matchId = await lockMatch(conn, update);
    return applyUpdate(conn, matchId, update);
  });
}

// Finds our match id for the provider's id and locks that match row until the
// transaction ends. Every write for a match goes through here, so writes for the
// same match run one at a time and the read-compare-write below can't race.
async function lockMatch(conn: PoolConnection, update: ProviderUpdate): Promise<string> {
  const [rows] = await conn.query<RowDataPacket[]>(
    'SELECT match_id FROM provider_matches WHERE provider = ? AND provider_match_id = ?',
    [update.provider, update.providerMatchId],
  );
  if (rows.length === 0) {
    throw new HttpError(404, `Unknown ${update.provider} match "${update.providerMatchId}"`);
  }
  const matchId: string = rows[0].match_id;
  await conn.query('SELECT id FROM matches WHERE id = ? FOR UPDATE', [matchId]);
  return matchId;
}

async function applyUpdate(
  conn: PoolConnection,
  matchId: string,
  update: ProviderUpdate,
): Promise<IngestResult> {
  let score: IngestResult['score'] = 'none';
  if (update.snapshot) {
    const saved = await saveSnapshotIfNewer(conn, matchId, update.provider, update.snapshot);
    score = saved ? 'applied' : 'ignored';
  }
  const ballsApplied = await saveBalls(conn, matchId, update.provider, update.balls);
  return { score, ballsApplied };
}

async function saveSnapshotIfNewer(
  conn: PoolConnection,
  matchId: string,
  provider: string,
  snapshot: Snapshot,
): Promise<boolean> {
  const [rows] = await conn.query<RowDataPacket[]>(
    'SELECT sequence, revision FROM scores WHERE match_id = ? AND provider = ?',
    [matchId, provider],
  );
  const stored =
    rows.length > 0 ? { sequence: rows[0].sequence, revision: rows[0].revision } : null;
  if (!isNewer(snapshot, stored)) {
    return false;
  }

  await conn.query(
    `INSERT INTO scores
       (match_id, provider, sequence, revision, status, innings, runs, wickets, overs, provider_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) AS new
     ON DUPLICATE KEY UPDATE
       sequence = new.sequence, revision = new.revision, status = new.status,
       innings = new.innings, runs = new.runs, wickets = new.wickets,
       overs = new.overs, provider_time = new.provider_time`,
    [
      matchId,
      provider,
      snapshot.sequence,
      snapshot.revision,
      snapshot.status,
      snapshot.innings,
      snapshot.runs,
      snapshot.wickets,
      snapshot.overs,
      toDate(snapshot.providerTime),
    ],
  );
  return true;
}

// Inserts new balls and replaces a stored ball only when the revision is higher.
// Returns how many balls were inserted or replaced.
async function saveBalls(
  conn: PoolConnection,
  matchId: string,
  provider: string,
  balls: Ball[],
): Promise<number> {
  if (balls.length === 0) return 0;

  const [rows] = await conn.query<RowDataPacket[]>(
    'SELECT ball_id, revision FROM commentary WHERE match_id = ? AND provider = ?',
    [matchId, provider],
  );
  const storedRevisions = new Map<string, number>();
  for (const row of rows) {
    storedRevisions.set(row.ball_id, row.revision);
  }

  let applied = 0;
  for (const ball of balls) {
    const storedRevision = storedRevisions.get(ball.ballId);
    if (storedRevision !== undefined && ball.revision <= storedRevision) {
      continue; // same or older revision: keep what we have
    }

    await conn.query(
      `INSERT INTO commentary
         (match_id, provider, ball_id, sequence, revision, innings, over_no, ball_no, text, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) AS new
       ON DUPLICATE KEY UPDATE
         sequence = new.sequence, revision = new.revision, innings = new.innings,
         over_no = new.over_no, ball_no = new.ball_no, text = new.text,
         occurred_at = new.occurred_at`,
      [
        matchId,
        provider,
        ball.ballId,
        ball.sequence,
        ball.revision,
        ball.innings,
        ball.over,
        ball.ball,
        ball.text,
        toDate(ball.occurredAt),
      ],
    );
    // Also covers a batch that lists the same ball twice.
    storedRevisions.set(ball.ballId, ball.revision);
    applied++;
  }
  return applied;
}

function toDate(iso: string | null): Date | null {
  return iso ? new Date(iso) : null;
}
