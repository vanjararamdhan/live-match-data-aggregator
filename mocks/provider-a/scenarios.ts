// Fixed Provider A events, taken from the worked push example in the assignment.
// Everything here is hard-coded so every run sends exactly the same thing.

export interface PushEvent {
  provider: 'provider-a';
  deliveryId: string;
  occurredAt: string;
  providerMatchId: string;
  snapshot?: {
    sequence: number;
    revision: number;
    status: string;
    innings: number;
    runs: number;
    wickets: number;
    overs: string;
  };
  commentary?: {
    ballId: string;
    sequence: number;
    revision: number;
    innings: number;
    over: number;
    ball: number;
    text: string;
  };
}

const MATCH = 'a-match-1001';

function at(second: number) {
  return new Date(Date.UTC(2026, 9, 22, 14, 0, second)).toISOString();
}

function snapshot(
  sequence: number,
  revision: number,
  runs: number,
  wickets: number,
  overs: string,
  status = 'live',
) {
  return { sequence, revision, status, innings: 1, runs, wickets, overs };
}

function ball(
  ballId: string,
  sequence: number,
  over: number,
  ballNo: number,
  text: string,
  revision = 1,
) {
  return { ballId, sequence, revision, innings: 1, over, ball: ballNo, text };
}

export const events = {
  d1: {
    provider: 'provider-a',
    deliveryId: 'd1',
    occurredAt: at(10),
    providerMatchId: MATCH,
    snapshot: snapshot(1, 1, 4, 0, '0.4'),
    commentary: ball('b1', 1, 0, 4, 'four'),
  },
  d2: {
    provider: 'provider-a',
    deliveryId: 'd2',
    occurredAt: at(20),
    providerMatchId: MATCH,
    snapshot: snapshot(2, 1, 4, 1, '0.5'),
    commentary: ball('b2', 2, 0, 5, 'out'),
  },
  d3: {
    provider: 'provider-a',
    deliveryId: 'd3',
    occurredAt: at(30),
    providerMatchId: MATCH,
    snapshot: snapshot(3, 1, 8, 1, '1.0'),
    commentary: ball('b3', 3, 0, 6, 'two runs, then a boundary'),
  },
  d4: {
    provider: 'provider-a',
    deliveryId: 'd4',
    occurredAt: at(40),
    providerMatchId: MATCH,
    snapshot: snapshot(4, 1, 10, 1, '1.1'),
    commentary: ball('b4', 4, 1, 1, 'pushed into the gap for two'),
  },
  // Commentary correction for b2. The snapshot is (4, 1) again, so it must not
  // change the score.
  d5: {
    provider: 'provider-a',
    deliveryId: 'd5',
    occurredAt: at(50),
    providerMatchId: MATCH,
    snapshot: snapshot(4, 1, 10, 1, '1.1'),
    commentary: ball('b2', 2, 0, 5, 'out, review stays out', 2),
  },
  // A real score correction: same sequence, higher revision.
  d6: {
    provider: 'provider-a',
    deliveryId: 'd6',
    occurredAt: at(55),
    providerMatchId: MATCH,
    snapshot: snapshot(4, 2, 11, 1, '1.1'),
  },
  // Status change only, no commentary.
  d7: {
    provider: 'provider-a',
    deliveryId: 'd7',
    occurredAt: at(60),
    providerMatchId: MATCH,
    snapshot: snapshot(5, 1, 11, 1, '1.1', 'innings_break'),
  },
} satisfies Record<string, PushEvent>;

<<<<<<< HEAD
const { d1, d2, d3, d4, d5, d6, d7 } = events;

export const scenarios: Record<string, PushEvent[]> = {
  ordered: [d1, d2, d3, d4],
  duplicate: [d1, d2, d2],
  // b4 (sequence 4) arrives before b3, and the older snapshot (3,1) arrives late.
  'out-of-order': [d1, d2, d4, d3],
  correction: [d1, d2, d3, d4, d5],
  // The six steps of the worked example, in that order.
  'worked-example': [d1, d2, d2, d4, d3, d5],
  // Worked example + score correction + innings break. Default for the demo.
  full: [d1, d2, d2, d4, d3, d5, d6, d7],
};
=======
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
>>>>>>> 40a693553fd53ee4205afb273fdf799575d9f121
