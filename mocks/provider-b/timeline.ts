import type { PollCommentaryResponse, PollScoreResponse } from '../../src/schemas/provider.js';

/** Fixed, evolving match served by the mock poll provider. */
type Snapshot = PollScoreResponse['snapshot'];
type Item = PollCommentaryResponse['items'][number];

export interface Frame {
  name: string;
  /** null means this frame answers HTTP 503. */
  state: { snapshot: Snapshot; items: Item[] } | null;
}

const at = (second: number) =>
  new Date(Date.parse('2026-10-22T14:00:00.000Z') + second * 1_000).toISOString();

function snapshot(
  sequence: number,
  runs: number,
  wickets: number,
  overs: string,
  second: number,
  status: Snapshot['status'] = 'live',
): Snapshot {
  return {
    sequence,
    revision: 1,
    status,
    innings: 1,
    runs,
    wickets,
    overs,
    asOf: at(second),
  };
}

function item(sequence: number, over: number, ball: number, text: string, revision = 1): Item {
  return {
    ballId: `inn1-${over}.${ball}`,
    sequence,
    revision,
    innings: 1,
    over,
    ball,
    text,
    occurredAt: at(sequence),
  };
}

const ball4 = item(76, 12, 4, 'Full and straight, driven to long-on for four.');
const ball5 = item(77, 12, 5, 'Driven through extra cover for four.');
const ball5Corrected = item(77, 12, 5, 'Edged past backward point for four.', 2);
const ball6 = item(78, 12, 6, 'Bowled him! The off stump is out of the ground.');

const initial = { snapshot: snapshot(15, 98, 2, '12.4', 10), items: [ball4] };
const newerScore = { snapshot: snapshot(16, 102, 2, '12.5', 20), items: [ball4] };
const newBall = { snapshot: newerScore.snapshot, items: [ball4, ball5] };
const recovered = {
  snapshot: snapshot(17, 102, 3, '13.0', 60),
  items: [ball4, ball5Corrected, ball6],
};

export const timeline: readonly Frame[] = [
  { name: 'initial', state: initial },
  { name: 'unchanged', state: initial },
  { name: 'newer-score', state: newerScore },
  { name: 'new-commentary', state: newBall },
  // Old tuple with a recent timestamp: the aggregator must ignore it.
  { name: 'stale', state: { snapshot: { ...initial.snapshot, asOf: at(50) }, items: [ball4] } },
  { name: 'error', state: null },
  { name: 'recovery-with-correction', state: recovered },
  {
    name: 'innings-break',
    state: {
      snapshot: snapshot(18, 102, 3, '13.0', 70, 'innings_break'),
      items: recovered.items,
    },
  },
];
