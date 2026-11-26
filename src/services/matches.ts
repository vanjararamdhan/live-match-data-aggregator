import type { RowDataPacket } from 'mysql2/promise';
import { getPool } from '../db';

// The read API shows one provider per match: the match's primary provider.
// That precedence rule lives in this join. The other provider's data is still
// stored, just not shown.
const MATCH_WITH_SCORE = `
  SELECT m.id, m.name, m.primary_provider,
         s.sequence, s.revision, s.status, s.innings, s.runs, s.wickets, s.overs,
         s.provider_time, s.updated_at
  FROM matches m
  LEFT JOIN scores s ON s.match_id = m.id AND s.provider = m.primary_provider`;

function toMatch(row: RowDataPacket) {
  const hasScore = row.sequence !== null;
  return {
    id: row.id,
    name: row.name,
    // No snapshot from the primary provider yet means the match hasn't started.
    status: hasScore ? row.status : 'scheduled',
    primaryProvider: row.primary_provider,
    score: hasScore
      ? {
          innings: row.innings,
          runs: row.runs,
          wickets: row.wickets,
          overs: row.overs,
          sequence: row.sequence,
          revision: row.revision,
          providerTime: row.provider_time ? row.provider_time.toISOString() : null,
          updatedAt: row.updated_at.toISOString(),
        }
      : null,
  };
}

export type MatchView = ReturnType<typeof toMatch>;

export async function listMatches(): Promise<MatchView[]> {
  const [rows] = await getPool().query<RowDataPacket[]>(`${MATCH_WITH_SCORE} ORDER BY m.id`);
  return rows.map(toMatch);
}

export async function getMatch(matchId: string): Promise<MatchView | null> {
  const [rows] = await getPool().query<RowDataPacket[]>(`${MATCH_WITH_SCORE} WHERE m.id = ?`, [
    matchId,
  ]);
  return rows.length > 0 ? toMatch(rows[0]) : null;
}

// One entry per ball, newest revision only (that's all we store), in the
// provider's sequence order rather than the order we received them.
export async function getCommentary(matchId: string) {
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT c.ball_id, c.sequence, c.revision, c.innings, c.over_no, c.ball_no, c.text,
            c.occurred_at, c.updated_at
     FROM matches m
     JOIN commentary c ON c.match_id = m.id AND c.provider = m.primary_provider
     WHERE m.id = ?
     ORDER BY c.sequence, c.ball_id`,
    [matchId],
  );
  return rows.map((row) => ({
    ballId: row.ball_id,
    sequence: row.sequence,
    revision: row.revision,
    innings: row.innings,
    over: row.over_no,
    ball: row.ball_no,
    text: row.text,
    occurredAt: row.occurred_at ? row.occurred_at.toISOString() : null,
    updatedAt: row.updated_at.toISOString(),
  }));
}
