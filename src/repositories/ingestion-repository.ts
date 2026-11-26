import type pg from 'pg';
import type { CommentaryItem, ProviderId, ScoreSnapshot } from '../domain/types.js';

export async function findMatchId(
  client: pg.PoolClient,
  provider: ProviderId,
  providerMatchId: string,
): Promise<string | null> {
  const { rows } = await client.query<{ match_id: string }>(
    'SELECT match_id FROM provider_matches WHERE provider = $1 AND provider_match_id = $2',
    [provider, providerMatchId],
  );
  return rows[0]?.match_id ?? null;
}

export type DeliveryRecord = { isNew: true } | { isNew: false; samePayload: boolean };

/**
 * Claims a delivery id. If another transaction is claiming the same id, the
 * insert waits for it to finish, so exactly one of them sees `isNew: true`.
 */
export async function recordDelivery(
  client: pg.PoolClient,
  delivery: { provider: ProviderId; deliveryId: string; matchId: string; payloadHash: string },
): Promise<DeliveryRecord> {
  const key = [delivery.provider, delivery.deliveryId];
  const inserted = await client.query(
    `INSERT INTO push_deliveries (provider, delivery_id, match_id, payload_hash)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (provider, delivery_id) DO NOTHING`,
    [...key, delivery.matchId, delivery.payloadHash],
  );
  if (inserted.rowCount === 1) return { isNew: true };

  const { rows } = await client.query<{ payload_hash: string }>(
    'SELECT payload_hash FROM push_deliveries WHERE provider = $1 AND delivery_id = $2',
    key,
  );
  return { isNew: false, samePayload: rows[0]?.payload_hash === delivery.payloadHash };
}

/**
 * Stores the snapshot only if (sequence, revision) is strictly greater than the
 * stored one for the same provider. Returns whether it was applied.
 */
export async function upsertScore(
  client: pg.PoolClient,
  matchId: string,
  provider: ProviderId,
  snapshot: ScoreSnapshot,
): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO provider_scores AS stored (
       match_id, provider, sequence, revision, status, innings, runs, wickets, overs, provider_time
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (match_id, provider) DO UPDATE SET
       sequence = excluded.sequence,
       revision = excluded.revision,
       status = excluded.status,
       innings = excluded.innings,
       runs = excluded.runs,
       wickets = excluded.wickets,
       overs = excluded.overs,
       provider_time = excluded.provider_time,
       updated_at = now()
     WHERE (excluded.sequence, excluded.revision) > (stored.sequence, stored.revision)`,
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
      snapshot.providerTime,
    ],
  );
  return result.rowCount === 1;
}

/**
 * Inserts new balls and replaces balls that arrive with a greater revision.
 * `items` must hold at most one entry per ballId (see `latestPerBall`).
 * Returns the number of rows inserted or replaced.
 */
export async function upsertCommentary(
  client: pg.PoolClient,
  matchId: string,
  provider: ProviderId,
  items: readonly CommentaryItem[],
): Promise<number> {
  if (items.length === 0) return 0;
  const result = await client.query(
    `INSERT INTO provider_commentary AS stored (
       match_id, provider, ball_id, sequence, revision, innings, over_number, ball_number,
       text, occurred_at
     )
     SELECT $1, $2, incoming.*
     FROM unnest(
       $3::text[], $4::bigint[], $5::int[], $6::int[], $7::int[], $8::int[], $9::text[],
       $10::timestamptz[]
     ) AS incoming (
       ball_id, sequence, revision, innings, over_number, ball_number, text, occurred_at
     )
     ORDER BY incoming.ball_id COLLATE "C"
     ON CONFLICT (match_id, provider, ball_id) DO UPDATE SET
       sequence = excluded.sequence,
       revision = excluded.revision,
       innings = excluded.innings,
       over_number = excluded.over_number,
       ball_number = excluded.ball_number,
       text = excluded.text,
       occurred_at = excluded.occurred_at,
       updated_at = now()
     WHERE excluded.revision > stored.revision`,
    [
      matchId,
      provider,
      items.map((item) => item.ballId),
      items.map((item) => item.sequence),
      items.map((item) => item.revision),
      items.map((item) => item.innings),
      items.map((item) => item.over),
      items.map((item) => item.ball),
      items.map((item) => item.text),
      items.map((item) => item.occurredAt),
    ],
  );
  return result.rowCount ?? 0;
}
