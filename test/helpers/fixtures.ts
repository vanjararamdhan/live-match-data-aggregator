import type {
  CommentaryItem,
  ProviderId,
  ProviderUpdate,
  ScoreSnapshot,
} from '../../src/domain/types.js';

export function snapshot(
  sequence: number,
  revision: number,
  overrides: Partial<ScoreSnapshot> = {},
): ScoreSnapshot {
  return {
    sequence,
    revision,
    status: 'live',
    innings: 1,
    runs: 0,
    wickets: 0,
    overs: '0.0',
    providerTime: null,
    ...overrides,
  };
}

export function ball(
  ballId: string,
  sequence: number,
  revision: number,
  overrides: Partial<CommentaryItem> = {},
): CommentaryItem {
  return {
    ballId,
    sequence,
    revision,
    innings: 1,
    over: 0,
    ball: 1,
    text: `text for ${ballId} r${revision}`,
    occurredAt: null,
    ...overrides,
  };
}

export function update(
  parts: Partial<ProviderUpdate> & { provider?: ProviderId } = {},
): ProviderUpdate {
  const provider = parts.provider ?? 'provider-a';
  return {
    provider,
    providerMatchId: provider === 'provider-a' ? 'a-match-1001' : 'b-match-1001',
    snapshot: null,
    commentary: [],
    ...parts,
  };
}

let counter = 0;
export const nextDeliveryId = () => `d-${++counter}`;
export const delivery = (deliveryId = nextDeliveryId(), payloadHash = `${deliveryId}-hash`) => ({
  deliveryId,
  payloadHash,
});
