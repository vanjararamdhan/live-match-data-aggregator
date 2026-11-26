import { describe, expect, it } from 'vitest';
import { pushEventSchema, toSnapshot } from '../../src/schemas/provider.js';

const base = {
  provider: 'provider-a',
  deliveryId: 'd-1',
  occurredAt: '2026-10-22T14:03:11.000Z',
  providerMatchId: 'a-match-1001',
};
const snapshot = {
  sequence: 42,
  revision: 1,
  status: 'live',
  innings: 1,
  runs: 98,
  wickets: 2,
  overs: '12.4',
};

describe('pushEventSchema', () => {
  it('accepts an event with only a snapshot', () => {
    expect(pushEventSchema.safeParse({ ...base, snapshot }).success).toBe(true);
  });

  it('accepts an event with only commentary', () => {
    const commentary = {
      ballId: 'inn1-12.4',
      sequence: 42,
      revision: 1,
      innings: 1,
      over: 12,
      ball: 4,
      text: 'Driven for four.',
    };
    expect(pushEventSchema.safeParse({ ...base, commentary }).success).toBe(true);
  });

  it('rejects an event with neither', () => {
    expect(pushEventSchema.safeParse(base).success).toBe(false);
  });

  it.each([
    ['revision below 1', { ...snapshot, revision: 0 }],
    ['negative runs', { ...snapshot, runs: -1 }],
    ['unknown status', { ...snapshot, status: 'rained-off' }],
    ['non-integer sequence', { ...snapshot, sequence: 1.5 }],
  ])('rejects a snapshot with %s', (_name, bad) => {
    expect(pushEventSchema.safeParse({ ...base, snapshot: bad }).success).toBe(false);
  });

  it('rejects text that Postgres cannot store', () => {
    expect(
      pushEventSchema.safeParse({ ...base, snapshot: { ...snapshot, overs: 'a\u0000b' } }).success,
    ).toBe(false);
  });

  // Values that any accidental numeric handling would change.
  it.each(['012.40', '1e3', '18.2 (DLS)', '0.0'])('keeps overs %s byte for byte', (overs) => {
    const parsed = pushEventSchema.parse({ ...base, snapshot: { ...snapshot, overs } });
    expect(toSnapshot(parsed.snapshot!, parsed.occurredAt).overs).toBe(overs);
  });
});
