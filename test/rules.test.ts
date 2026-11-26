import { describe, expect, it } from 'vitest';
import { isNewer } from '../src/services/ingest';
import { pushEventSchema } from '../src/validation';
import { events } from '../mocks/provider-a/scenarios';

describe('isNewer', () => {
  it('compares sequence first, then revision', () => {
    expect(isNewer({ sequence: 5, revision: 1 }, { sequence: 4, revision: 9 })).toBe(true);
    expect(isNewer({ sequence: 4, revision: 2 }, { sequence: 4, revision: 1 })).toBe(true);
    expect(isNewer({ sequence: 4, revision: 1 }, { sequence: 4, revision: 1 })).toBe(false);
    expect(isNewer({ sequence: 4, revision: 9 }, { sequence: 5, revision: 1 })).toBe(false);
    expect(isNewer({ sequence: 4, revision: 1 }, { sequence: 4, revision: 2 })).toBe(false);
  });

  it('treats anything as newer than nothing', () => {
    expect(isNewer({ sequence: 0, revision: 1 }, null)).toBe(true);
  });
});

describe('push event validation', () => {
  it('accepts the scenario events', () => {
    for (const event of Object.values(events)) {
      expect(pushEventSchema.safeParse(event).success).toBe(true);
    }
  });

  it('rejects an event with neither snapshot nor commentary', () => {
    const { snapshot, commentary, ...rest } = events.d1;
    expect(pushEventSchema.safeParse(rest).success).toBe(false);
  });

  it('rejects an unknown status and a zero revision', () => {
    const badStatus = { ...events.d1, snapshot: { ...events.d1.snapshot, status: 'paused' } };
    const badRevision = { ...events.d1, commentary: { ...events.d1.commentary, revision: 0 } };
    expect(pushEventSchema.safeParse(badStatus).success).toBe(false);
    expect(pushEventSchema.safeParse(badRevision).success).toBe(false);
  });
});
