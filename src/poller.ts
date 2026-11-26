import { ingestPoll } from './services/ingest';
import { pollBalls, pollCommentarySchema, pollScoreSchema, pollSnapshot } from './validation';

export interface PollerOptions {
  baseUrl: string;
  providerMatchId: string;
  intervalMs: number;
  timeoutMs: number;
}

async function fetchJson(url: string, timeoutMs: number): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    throw new Error(`GET ${url} returned ${res.status}`);
  }
  return res.json();
}

// Polls score and commentary once. They are fetched separately so one failing
// endpoint doesn't stop the other from updating. If a request fails, nothing is
// written, so clients keep getting the last good data.
// Returns true if both succeeded.
export async function pollOnce(options: PollerOptions): Promise<boolean> {
  const base = `${options.baseUrl}/provider/matches/${encodeURIComponent(options.providerMatchId)}`;
  let ok = true;

  try {
    const body = pollScoreSchema.parse(await fetchJson(`${base}/score`, options.timeoutMs));
    checkMatchId(body.providerMatchId, options.providerMatchId);
    await ingestPoll({
      provider: 'provider-b',
      providerMatchId: body.providerMatchId,
      snapshot: pollSnapshot(body),
      balls: [],
    });
  } catch (err) {
    ok = false;
    console.warn(`[poller] score poll failed: ${(err as Error).message}`);
  }

  try {
    const body = pollCommentarySchema.parse(
      await fetchJson(`${base}/commentary`, options.timeoutMs),
    );
    checkMatchId(body.providerMatchId, options.providerMatchId);
    await ingestPoll({
      provider: 'provider-b',
      providerMatchId: body.providerMatchId,
      snapshot: null,
      balls: pollBalls(body),
    });
  } catch (err) {
    ok = false;
    console.warn(`[poller] commentary poll failed: ${(err as Error).message}`);
  }

  return ok;
}

function checkMatchId(received: string, expected: string) {
  if (received !== expected) {
    throw new Error(`provider returned match "${received}", expected "${expected}"`);
  }
}

// Polls on a fixed interval until the returned stop function is called. The next
// poll is scheduled only after the current one finishes, so polls never overlap.
export function startPoller(options: PollerOptions): () => Promise<void> {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let currentPoll: Promise<unknown> = Promise.resolve();

  const tick = () => {
    currentPoll = pollOnce(options).finally(() => {
      if (!stopped) timer = setTimeout(tick, options.intervalMs);
    });
  };
  tick();

  return async () => {
    stopped = true;
    clearTimeout(timer);
    await currentPoll; // let an in-progress poll finish its write
  };
}
