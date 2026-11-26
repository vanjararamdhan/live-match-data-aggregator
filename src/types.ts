export type Provider = 'provider-a' | 'provider-b';

export const MATCH_STATUSES = [
  'scheduled',
  'live',
  'innings_break',
  'completed',
  'abandoned',
] as const;
export type MatchStatus = (typeof MATCH_STATUSES)[number];

// A provider's full scoreboard at one point in time (not a delta).
export interface Snapshot {
  sequence: number;
  revision: number;
  status: MatchStatus;
  innings: number;
  runs: number;
  wickets: number;
  overs: string; // stored exactly as the provider sent it, e.g. "12.4"
  providerTime: string | null;
}

export interface Ball {
  ballId: string;
  sequence: number;
  revision: number;
  innings: number;
  over: number;
  ball: number;
  text: string;
  occurredAt: string | null;
}

// Both providers' payloads are converted into this one shape before anything
// is written, so the ingest code doesn't care where the data came from.
export interface ProviderUpdate {
  provider: Provider;
  providerMatchId: string;
  snapshot: Snapshot | null;
  balls: Ball[];
}
