import { setTimeout as sleep } from 'node:timers/promises';
import type { Step } from './scenarios.js';

export interface SendOptions {
  url: string;
  delayMs?: number;
  maxAttempts?: number;
  retryDelayMs?: number;
  log?: (line: string) => void;
}

export interface SendResult {
  deliveryId: string;
  status: number;
  body: unknown;
}

/**
 * Behaves like a real push provider: after a network error, a 5xx or a 429 it
 * resends the identical message (same deliveryId). Other 4xx responses are
 * permanent, so it stops.
 */
export async function sendTimeline(steps: Step[], options: SendOptions): Promise<SendResult[]> {
  const { url, delayMs = 0, maxAttempts = 10, retryDelayMs = 500, log = () => undefined } = options;
  const results: SendResult[] = [];

  for (const [index, { note, event }] of steps.entries()) {
    if (index > 0 && delayMs > 0) await sleep(delayMs);
    for (let attempt = 1; ; attempt += 1) {
      let failure: string;
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(event),
          redirect: 'error',
          signal: AbortSignal.timeout(5_000),
        });
        const text = await response.text();
        if (response.ok) {
          log(`${event.deliveryId} [${note}] -> ${response.status} ${text}`);
          results.push({
            deliveryId: event.deliveryId,
            status: response.status,
            body: JSON.parse(text),
          });
          break;
        }
        failure = `HTTP ${response.status} ${text}`;
        if (response.status < 500 && response.status !== 429) {
          throw new PermanentFailure(`${event.deliveryId} was rejected: ${failure}`);
        }
      } catch (error) {
        if (error instanceof PermanentFailure) throw error;
        failure = error instanceof Error ? error.message : String(error);
      }
      if (attempt >= maxAttempts) {
        throw new Error(`${event.deliveryId} failed after ${attempt} attempts: ${failure}`);
      }
      log(`${event.deliveryId} attempt ${attempt} failed (${failure}); retrying`);
      await sleep(retryDelayMs * Math.min(attempt, 5));
    }
  }
  return results;
}

class PermanentFailure extends Error {}
