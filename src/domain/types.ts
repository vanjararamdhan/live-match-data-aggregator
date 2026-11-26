export const PROVIDER_IDS = ['provider-a', 'provider-b'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const MATCH_STATUSES = [
  'scheduled',
  'live',
  'innings_break',
  'completed',
  'abandoned',
] as const;
export type MatchStatus = (typeof MATCH_STATUSES)[number];

/** A provider's full scoreboard at one version. It is never a delta. */
export interface ScoreSnapshot {
  sequence: number;
  revision: number;
  status: MatchStatus;
  innings: number;
  runs: number;
  wickets: number;
  /** Opaque provider string such as "12.4". Never parsed. */
  overs: string;
  /** Informational only: it never decides which snapshot wins. */
  providerTime: string | null;
}

export interface CommentaryItem {
  ballId: string;
  sequence: number;
  revision: number;
  innings: number;
  over: number;
  ball: number;
  text: string;
  occurredAt: string | null;
}

/** The common internal model that both the push and the poll path produce. */
export interface ProviderUpdate {
  provider: ProviderId;
  providerMatchId: string;
  snapshot: ScoreSnapshot | null;
  commentary: CommentaryItem[];
}
