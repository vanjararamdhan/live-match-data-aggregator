import type pg from 'pg';
import { withTransaction } from '../db/transaction.js';
import { latestPerBall } from '../domain/commentary.js';
import type { ProviderId, ProviderUpdate } from '../domain/types.js';
import {
  findMatchId,
  recordDelivery,
  upsertCommentary,
  upsertScore,
} from '../repositories/ingestion-repository.js';

export class UnknownProviderMatchError extends Error {
  constructor(provider: ProviderId, providerMatchId: string) {
    super(`No match is mapped to ${provider} match "${providerMatchId}"`);
    this.name = 'UnknownProviderMatchError';
  }
}

export interface ApplyOutcome {
  /** "stale" means the stored snapshot is the same or newer. */
  score: 'applied' | 'stale' | 'absent';
  commentary: { received: number; applied: number };
}

export type PushOutcome =
  | ({ status: 'processed'; matchId: string } & ApplyOutcome)
  | { status: 'duplicate'; matchId: string; samePayload: boolean };

export interface Delivery {
  deliveryId: string;
  payloadHash: string;
}

/** The single write path: push and poll both end up here. */
export class IngestionService {
  constructor(private readonly pool: pg.Pool) {}

  /**
   * Applies a pushed message exactly once per (provider, deliveryId). The ledger
   * row and the data commit together, so a crash leaves both or neither.
   */
  async ingestPush(update: ProviderUpdate, delivery: Delivery): Promise<PushOutcome> {
    return withTransaction(this.pool, async (client) => {
      const matchId = await this.requireMatchId(client, update);
      const record = await recordDelivery(client, {
        provider: update.provider,
        matchId,
        ...delivery,
      });
      if (!record.isNew) {
        return { status: 'duplicate', matchId, samePayload: record.samePayload };
      }
      return { status: 'processed', matchId, ...(await this.apply(client, matchId, update)) };
    });
  }

  /** Polled data has no message id; the version rules alone make it idempotent. */
  async ingestPoll(update: ProviderUpdate): Promise<ApplyOutcome> {
    return withTransaction(this.pool, async (client) => {
      const matchId = await this.requireMatchId(client, update);
      return this.apply(client, matchId, update);
    });
  }

  private async requireMatchId(client: pg.PoolClient, update: ProviderUpdate): Promise<string> {
    const matchId = await findMatchId(client, update.provider, update.providerMatchId);
    if (matchId === null) {
      throw new UnknownProviderMatchError(update.provider, update.providerMatchId);
    }
    return matchId;
  }

  /** Score first, then commentary: every writer locks rows in the same order. */
  private async apply(
    client: pg.PoolClient,
    matchId: string,
    { provider, snapshot, commentary }: ProviderUpdate,
  ): Promise<ApplyOutcome> {
    let score: ApplyOutcome['score'] = 'absent';
    if (snapshot) {
      score = (await upsertScore(client, matchId, provider, snapshot)) ? 'applied' : 'stale';
    }
    const applied = await upsertCommentary(client, matchId, provider, latestPerBall(commentary));
    return { score, commentary: { received: commentary.length, applied } };
  }
}
