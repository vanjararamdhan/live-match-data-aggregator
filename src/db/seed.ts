import type pg from 'pg';
import type { ProviderId } from '../domain/types.js';
import { withTransaction } from './transaction.js';

export interface MatchSeed {
  id: string;
  name: string;
  primaryProvider: ProviderId;
  providerMatchIds: Record<ProviderId, string>;
}

/** Creates or updates a client-facing match and its provider id mapping. */
export async function seedMatch(pool: pg.Pool, seed: MatchSeed): Promise<void> {
  await withTransaction(pool, async (client) => {
    await client.query(
      `INSERT INTO matches (id, name, primary_provider) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE
         SET name = excluded.name, primary_provider = excluded.primary_provider`,
      [seed.id, seed.name, seed.primaryProvider],
    );
    for (const [provider, providerMatchId] of Object.entries(seed.providerMatchIds)) {
      await client.query(
        `INSERT INTO provider_matches (provider, provider_match_id, match_id) VALUES ($1, $2, $3)
         ON CONFLICT (match_id, provider) DO UPDATE
           SET provider_match_id = excluded.provider_match_id`,
        [provider, providerMatchId, seed.id],
      );
    }
  });
}
