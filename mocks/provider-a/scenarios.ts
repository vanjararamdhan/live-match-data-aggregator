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
