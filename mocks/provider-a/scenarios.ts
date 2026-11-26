import type { PushEvent } from '../../src/schemas/provider.js';

/**
 * Scripted timelines for the mock push provider. Everything here is fixed data,
 * so every run sends exactly the same messages in the same order.
 */
type Snapshot = NonNullable<PushEvent['snapshot']>;
type Ball = NonNullable<PushEvent['commentary']>;

export interface Step {
  note: string;
  event: PushEvent;
}

const BASE_TIME = Date.parse('2026-10-22T14:00:00.000Z');

function event(
  providerMatchId: string,
  deliveryId: string,
  second: number,
  body: { snapshot?: Snapshot; commentary?: Ball },
): PushEvent {
  return {
    provider: 'provider-a',
    deliveryId,
    occurredAt: new Date(BASE_TIME + second * 1_000).toISOString(),
    providerMatchId,
    ...body,
  };
}

function score(
  sequence: number,
  runs: number,
  wickets: number,
  overs: string,
  revision = 1,
  status: Snapshot['status'] = 'live',
): Snapshot {
  return { sequence, revision, status, innings: 1, runs, wickets, overs };
}

function ball(sequence: number, number: number, text: string, revision = 1): Ball {
  return {
    ballId: `inn1-12.${number}`,
    sequence,
    revision,
    innings: 1,
    over: 12,
    ball: number,
    text,
  };
}

type Timeline = (providerMatchId: string) => Step[];

/**
 * Each scenario gets its own sequence band, so running one after another against
 * the same match still applies: a second scenario in a lower band would be
 * correctly ignored as stale and look like a broken mock.
 */
function messages(match: string, prefix: string, band: number) {
  const id = (n: number) => `${prefix}-d${n}`;
  const seq = (n: number) => band + n;
  return {
    first: event(match, id(1), 1, {
      snapshot: score(seq(0), 90, 2, '12.2'),
      commentary: ball(seq(0), 2, 'Pushed into the gap for two.'),
    }),
    second: event(match, id(2), 2, {
      snapshot: score(seq(1), 94, 2, '12.3'),
      commentary: ball(seq(1), 3, 'Cut hard past point for four.'),
    }),
    third: event(match, id(3), 3, {
      snapshot: score(seq(2), 98, 2, '12.4'),
      commentary: ball(seq(2), 4, 'Full and straight, driven to long-on for four.'),
    }),
    fourth: event(match, id(4), 4, {
      snapshot: score(seq(3), 99, 2, '12.5'),
      commentary: ball(seq(3), 5, 'Worked to deep square for a single.'),
    }),
    correction: event(match, id(5), 5, {
      commentary: ball(seq(2), 4, 'Driven past long-on; the rope is reached for four.', 2),
    }),
    scoreCorrection: event(match, id(6), 6, { snapshot: score(seq(3), 100, 2, '12.5', 2) }),
    statusChange: event(match, id(7), 7, {
      snapshot: score(seq(4), 100, 2, '12.5', 1, 'innings_break'),
    }),
  };
}

export const scenarios = {
  /** Every message arrives once, in order. */
  ordered: (match) => {
    const m = messages(match, 'ordered', 100);
    return [m.first, m.second, m.third, m.fourth].map((e) => ({ note: 'in order', event: e }));
  },
  /** One message is delivered twice. */
  duplicate: (match) => {
    const m = messages(match, 'duplicate', 200);
    return [
      { note: 'first delivery', event: m.first },
      { note: 'next delivery', event: m.second },
      { note: 'same deliveryId again', event: m.second },
    ];
  },
  /** A higher commentary sequence arrives before a lower one. */
  'out-of-order': (match) => {
    const m = messages(match, 'out-of-order', 300);
    return [
      { note: 'in order', event: m.first },
      { note: 'in order', event: m.second },
      { note: 'arrives early (sequence 303)', event: m.fourth },
      { note: 'arrives late (sequence 302)', event: m.third },
    ];
  },
  /** An older snapshot is delivered after a newer one. */
  'delayed-snapshot': (match) => {
    const m = messages(match, 'delayed-snapshot', 400);
    return [
      { note: 'newer snapshot (403)', event: m.fourth },
      { note: 'delayed older snapshot (401)', event: m.second },
    ];
  },
  /** An earlier ball is corrected. */
  correction: (match) => {
    const m = messages(match, 'correction', 500);
    return [
      { note: 'original ball', event: m.third },
      { note: 'later ball', event: m.fourth },
      { note: 'correction of the earlier ball', event: m.correction },
    ];
  },
  /** All of the above in one match, then a score correction and a status change. */
  full: (match) => {
    const m = messages(match, 'full', 600);
    return [
      { note: 'in order', event: m.first },
      { note: 'in order', event: m.second },
      { note: 'same deliveryId again', event: m.second },
      { note: 'arrives early (sequence 603)', event: m.fourth },
      { note: 'arrives late, older snapshot (602)', event: m.third },
      { note: 'commentary correction (revision 2)', event: m.correction },
      { note: 'score correction (603, revision 2)', event: m.scoreCorrection },
      { note: 'status change only', event: m.statusChange },
    ];
  },
} satisfies Record<string, Timeline>;

export type ScenarioName = keyof typeof scenarios;

export function isScenarioName(name: string): name is ScenarioName {
  return Object.hasOwn(scenarios, name);
}
