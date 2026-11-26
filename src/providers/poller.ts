import type { ProviderUpdate } from '../domain/types.js';
import {
  pollCommentarySchema,
  pollScoreSchema,
  toCommentaryItem,
  toSnapshot,
} from '../schemas/provider.js';
import type { ApplyOutcome, IngestionService } from '../services/ingestion-service.js';
import { getJson } from './http-json.js';

const MAX_BACKOFF_MS = 30_000;

export interface PollerLogger {
  warn(details: object, message: string): void;
  info(details: object, message: string): void;
}

export interface PollerOptions {
  baseUrl: string;
  providerMatchId: string;
  intervalMs: number;
  timeoutMs: number;
  ingestion: Pick<IngestionService, 'ingestPoll'>;
  logger: PollerLogger;
}

/** In memory only: it describes this process, not the match. */
export interface PollerHealth {
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
}

/**
 * Polls Provider B for one match. Cycles never overlap, a failed request changes
 * nothing in storage, and repeated failures back off exponentially.
 */
export class ProviderBPoller {
  private readonly health: PollerHealth = {
    lastSuccessAt: null,
    lastFailureAt: null,
    lastError: null,
    consecutiveFailures: 0,
  };
  private shutdown = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<unknown> = Promise.resolve();
  private running = false;

  constructor(private readonly options: PollerOptions) {}

  getHealth(): PollerHealth {
    return { ...this.health };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.shutdown = new AbortController();
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.running = false;
    clearTimeout(this.timer);
    this.shutdown.abort();
    await this.inFlight;
  }

  /**
   * Fetches score and commentary independently, so one failing endpoint does not
   * block the other. Resolves to true when both succeeded. Never rejects.
   */
  async pollOnce(): Promise<boolean> {
    const results = await Promise.allSettled([this.pollScore(), this.pollCommentary()]);
    if (this.shutdown.signal.aborted) return false;

    const errors = results
      .filter((result) => result.status === 'rejected')
      .map((result) => describe(result.reason));
    const now = new Date().toISOString();
    if (errors.length === 0) {
      if (this.health.consecutiveFailures > 0) {
        this.options.logger.info({ provider: 'provider-b' }, 'provider recovered');
      }
      this.health.lastSuccessAt = now;
      this.health.lastError = null;
      this.health.consecutiveFailures = 0;
      return true;
    }
    this.health.lastFailureAt = now;
    this.health.lastError = errors.join('; ');
    this.health.consecutiveFailures += 1;
    this.options.logger.warn(
      {
        provider: 'provider-b',
        providerMatchId: this.options.providerMatchId,
        consecutiveFailures: this.health.consecutiveFailures,
        errors,
      },
      'poll failed; keeping the last good state',
    );
    return false;
  }

  nextDelayMs(): number {
    const { intervalMs } = this.options;
    const backoff = intervalMs * 2 ** Math.min(this.health.consecutiveFailures, 10);
    return Math.min(backoff, Math.max(intervalMs, MAX_BACKOFF_MS));
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      // pollOnce never rejects, but an unhandled rejection here would end the
      // process, so the whole cycle is guarded.
      this.inFlight = this.pollOnce()
        .then(() => {
          if (this.running) this.schedule(this.nextDelayMs());
        })
        .catch((error: unknown) => {
          this.options.logger.warn({ provider: 'provider-b', err: error }, 'poll cycle failed');
        });
    }, delayMs);
  }

  private async pollScore(): Promise<ApplyOutcome> {
    const body = pollScoreSchema.parse(await this.fetch('score'));
    return this.ingest(body.providerMatchId, {
      snapshot: toSnapshot(body.snapshot, body.snapshot.asOf),
      commentary: [],
    });
  }

  private async pollCommentary(): Promise<ApplyOutcome> {
    const body = pollCommentarySchema.parse(await this.fetch('commentary'));
    return this.ingest(body.providerMatchId, {
      snapshot: null,
      commentary: body.items.map((item) => toCommentaryItem(item, item.occurredAt)),
    });
  }

  private fetch(resource: 'score' | 'commentary'): Promise<unknown> {
    const id = encodeURIComponent(this.options.providerMatchId);
    const base = this.options.baseUrl.replace(/\/+$/, '');
    return getJson(
      new URL(`${base}/provider/matches/${id}/${resource}`),
      AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(this.options.timeoutMs)]),
    );
  }

  private ingest(
    receivedId: string,
    data: Pick<ProviderUpdate, 'snapshot' | 'commentary'>,
  ): Promise<ApplyOutcome> {
    const expected = this.options.providerMatchId;
    if (receivedId !== expected) {
      throw new Error(`Provider answered for match "${receivedId}", expected "${expected}"`);
    }
    return this.options.ingestion.ingestPoll({
      provider: 'provider-b',
      providerMatchId: expected,
      ...data,
    });
  }
}

function describe(reason: unknown): string {
  if (!(reason instanceof Error)) return String(reason);
  const cause = reason.cause instanceof Error ? ` (${reason.cause.message})` : '';
  return `${reason.message}${cause}`.slice(0, 500);
}
