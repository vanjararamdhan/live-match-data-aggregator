import type pg from 'pg';
import type { CommentaryItem, MatchStatus, ProviderId, ScoreSnapshot } from '../domain/types.js';

export interface StoredScore extends ScoreSnapshot {
  updatedAt: string;
}

export interface MatchView {
  id: string;
  name: string;
  primaryProvider: ProviderId;
  status: MatchStatus;
  /** Newest snapshot from the primary provider, if it has sent one. */
  score: StoredScore | null;
}

export interface CommentaryEntry extends CommentaryItem {
  updatedAt: string;
}

export interface CommentaryCursor {
  sequence: number;
  ballId: string;
}

export interface ProviderState {
  provider: ProviderId;
  providerMatchId: string;
  isPrimary: boolean;
  score: StoredScore | null;
  balls: number;
}

interface ScoreRow {
  sequence: string | null;
  revision: number;
  status: MatchStatus;
  innings: number;
  runs: number;
  wickets: number;
  overs: string;
  provider_time: Date | null;
  updated_at: Date;
}

interface MatchRow extends ScoreRow {
  id: string;
  name: string;
  primary_provider: ProviderId;
}

const SCORE_COLUMNS = `s.sequence, s.revision, s.status, s.innings, s.runs, s.wickets, s.overs,
  s.provider_time, s.updated_at`;

/** The precedence rule lives in this join: only the primary provider's score is read. */
const MATCH_FROM = `FROM matches m
  LEFT JOIN provider_scores s ON s.match_id = m.id AND s.provider = m.primary_provider`;

const EFFECTIVE_STATUS = `coalesce(s.status, 'scheduled')`;

function toScore(row: ScoreRow): StoredScore | null {
  if (row.sequence === null) return null;
  return {
    sequence: Number(row.sequence),
    revision: row.revision,
    status: row.status,
    innings: row.innings,
    runs: row.runs,
    wickets: row.wickets,
    overs: row.overs,
    providerTime: row.provider_time?.toISOString() ?? null,
    updatedAt: row.updated_at.toISOString(),
  };
}

function toMatch(row: MatchRow): MatchView {
  const score = toScore(row);
  return {
    id: row.id,
    name: row.name,
    primaryProvider: row.primary_provider,
    status: score?.status ?? 'scheduled',
    score,
  };
}

export interface ListMatchesQuery {
  status?: MatchStatus | undefined;
  sort: 'id' | 'name';
  order: 'asc' | 'desc';
  limit: number;
  offset: number;
}

export class MatchRepository {
  constructor(private readonly pool: pg.Pool) {}

  async list(query: ListMatchesQuery): Promise<{ matches: MatchView[]; total: number }> {
    // Identifiers cannot be bound as parameters, so they come from fixed maps only.
    const sortColumn = { id: 'm.id', name: 'm.name' }[query.sort];
    const direction = query.order === 'desc' ? 'DESC' : 'ASC';
    const filter = `WHERE ($1::text IS NULL OR ${EFFECTIVE_STATUS} = $1)`;
    const status = query.status ?? null;

    const [page, count] = await Promise.all([
      this.pool.query<MatchRow>(
        `SELECT m.id, m.name, m.primary_provider, ${SCORE_COLUMNS} ${MATCH_FROM} ${filter}
         ORDER BY ${sortColumn} ${direction}, m.id ${direction}
         LIMIT $2 OFFSET $3`,
        [status, query.limit, query.offset],
      ),
      this.pool.query<{ total: number }>(`SELECT count(*)::int AS total ${MATCH_FROM} ${filter}`, [
        status,
      ]),
    ]);
    return { matches: page.rows.map(toMatch), total: count.rows[0]?.total ?? 0 };
  }

  async findById(matchId: string): Promise<MatchView | null> {
    const { rows } = await this.pool.query<MatchRow>(
      `SELECT m.id, m.name, m.primary_provider, ${SCORE_COLUMNS} ${MATCH_FROM} WHERE m.id = $1`,
      [matchId],
    );
    return rows[0] ? toMatch(rows[0]) : null;
  }

  /**
   * One provider's balls in sequence order, with keyset pagination.
   *
   * The provider is passed in rather than joined from `matches`, so it is a
   * constant at plan time and `provider_commentary_order_idx` can be used as an
   * index-only scan. Joining it instead forces a sequential scan and a sort of
   * every ball in the match on each page.
   */
  async listCommentary(
    matchId: string,
    provider: ProviderId,
    options: { limit: number; order: 'asc' | 'desc'; after: CommentaryCursor | null },
  ): Promise<{ items: CommentaryEntry[]; nextCursor: CommentaryCursor | null }> {
    const direction = options.order === 'desc' ? 'DESC' : 'ASC';
    const comparison = options.order === 'desc' ? '<' : '>';
    const parameters: unknown[] = [matchId, provider, options.limit + 1];
    let afterClause = '';
    if (options.after) {
      parameters.push(options.after.sequence, options.after.ballId);
      afterClause = `AND (c.sequence, c.ball_id) ${comparison} ($4::bigint, $5::text)`;
    }
    const { rows } = await this.pool.query<{
      ball_id: string;
      sequence: string;
      revision: number;
      innings: number;
      over_number: number;
      ball_number: number;
      text: string;
      occurred_at: Date | null;
      updated_at: Date;
    }>(
      `SELECT c.ball_id, c.sequence, c.revision, c.innings, c.over_number, c.ball_number,
              c.text, c.occurred_at, c.updated_at
       FROM provider_commentary c
       WHERE c.match_id = $1 AND c.provider = $2 ${afterClause}
       ORDER BY c.sequence ${direction}, c.ball_id ${direction}
       LIMIT $3`,
      parameters,
    );
    const items = rows.slice(0, options.limit).map((row) => ({
      ballId: row.ball_id,
      sequence: Number(row.sequence),
      revision: row.revision,
      innings: row.innings,
      over: row.over_number,
      ball: row.ball_number,
      text: row.text,
      occurredAt: row.occurred_at?.toISOString() ?? null,
      updatedAt: row.updated_at.toISOString(),
    }));
    const last = items.at(-1);
    const nextCursor =
      rows.length > options.limit && last ? { sequence: last.sequence, ballId: last.ballId } : null;
    return { items, nextCursor };
  }

  /** What each provider has sent, side by side. Used to inspect disagreements. */
  async providerStates(matchId: string): Promise<ProviderState[]> {
    const { rows } = await this.pool.query<
      ScoreRow & {
        provider: ProviderId;
        provider_match_id: string;
        is_primary: boolean;
        balls: number;
      }
    >(
      `SELECT p.provider, p.provider_match_id, p.provider = m.primary_provider AS is_primary,
              (SELECT count(*)::int FROM provider_commentary c
                WHERE c.match_id = p.match_id AND c.provider = p.provider) AS balls,
              ${SCORE_COLUMNS}
       FROM provider_matches p
       JOIN matches m ON m.id = p.match_id
       LEFT JOIN provider_scores s ON s.match_id = p.match_id AND s.provider = p.provider
       WHERE p.match_id = $1
       ORDER BY p.provider`,
      [matchId],
    );
    return rows.map((row) => ({
      provider: row.provider,
      providerMatchId: row.provider_match_id,
      isPrimary: row.is_primary,
      score: toScore(row),
      balls: row.balls,
    }));
  }
}
