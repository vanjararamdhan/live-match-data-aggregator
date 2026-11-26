import express from 'express';

// Provider B mock: serves a fixed timeline of responses. The current step only
// changes when next() / reset() / goTo() is called (or POST /control/...), so
// tests and demos always see the same sequence.

const MATCH = 'b-match-1001';

interface Item {
  ballId: string;
  sequence: number;
  revision: number;
  innings: number;
  over: number;
  ball: number;
  text: string;
  occurredAt: string;
}

interface Step {
  name: string;
  error?: number; // respond with this HTTP status instead of data
  score?: {
    sequence: number;
    revision: number;
    status: string;
    innings: number;
    runs: number;
    wickets: number;
    overs: string;
    asOf: string;
  };
  items?: Item[];
}

function at(second: number) {
  return new Date(Date.UTC(2026, 9, 22, 14, 0, second)).toISOString();
}

function score(
  sequence: number,
  runs: number,
  wickets: number,
  overs: string,
  asOf: string,
  status = 'live',
) {
  return { sequence, revision: 1, status, innings: 1, runs, wickets, overs, asOf };
}

// Provider B numbers its own sequences (10, 11...); they mean nothing next to Provider A's.
const ball1: Item = {
  ballId: 'inn1-0.1',
  sequence: 70,
  revision: 1,
  innings: 1,
  over: 0,
  ball: 1,
  text: 'Short of a length, cut away for four.',
  occurredAt: at(10),
};
const ball2: Item = {
  ballId: 'inn1-0.2',
  sequence: 71,
  revision: 1,
  innings: 1,
  over: 0,
  ball: 2,
  text: 'Edged and taken at slip.',
  occurredAt: at(20),
};
const ball2Corrected: Item = {
  ...ball2,
  revision: 2,
  text: 'Edged and taken at slip. Review confirms the catch.',
};
const ball3: Item = {
  ballId: 'inn1-0.3',
  sequence: 72,
  revision: 1,
  innings: 1,
  over: 0,
  ball: 3,
  text: 'Lofted over mid-off for six.',
  occurredAt: at(30),
};

export const timeline: Step[] = [
  { name: 'first ball', score: score(10, 4, 0, '0.1', at(10)), items: [ball1] },
  { name: 'unchanged', score: score(10, 4, 0, '0.1', at(10)), items: [ball1] },
  {
    name: 'newer score and a new ball',
    score: score(11, 4, 1, '0.2', at(20)),
    items: [ball1, ball2],
  },
  // An older tuple (10,1) with the most recent timestamp yet. It must still lose to (11,1).
  { name: 'stale response', score: score(10, 4, 0, '0.1', at(25)), items: [ball1, ball2] },
  { name: 'temporary error', error: 503 },
  {
    name: 'recovered, new ball',
    score: score(12, 10, 1, '0.3', at(30)),
    items: [ball1, ball2, ball3],
  },
  {
    name: 'commentary correction',
    score: score(12, 10, 1, '0.3', at(30)),
    items: [ball1, ball2Corrected, ball3],
  },
  {
    name: 'innings break',
    score: score(13, 10, 1, '0.3', at(40), 'innings_break'),
    items: [ball1, ball2Corrected, ball3],
  },
];

export function createProviderB() {
  let stepIndex = 0;
  const app = express();

  const control = {
    current: () => ({ step: stepIndex, name: timeline[stepIndex].name, total: timeline.length }),
    next: () => {
      stepIndex = Math.min(stepIndex + 1, timeline.length - 1);
      return control.current();
    },
    goTo: (index: number) => {
      stepIndex = Math.max(0, Math.min(index, timeline.length - 1));
      return control.current();
    },
    reset: () => control.goTo(0),
  };

  app.get('/provider/matches/:id/:resource', (req, res) => {
    const { id, resource } = req.params;
    if (id !== MATCH || (resource !== 'score' && resource !== 'commentary')) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    const step = timeline[stepIndex];
    if (step.error) {
      res.status(step.error).json({ error: 'Service temporarily unavailable' });
      return;
    }
    if (resource === 'score') {
      res.json({ provider: 'provider-b', providerMatchId: MATCH, snapshot: step.score });
    } else {
      res.json({ provider: 'provider-b', providerMatchId: MATCH, items: step.items });
    }
  });

  app.get('/control', (_req, res) => {
    res.json(control.current());
  });
  app.post('/control/next', (_req, res) => {
    res.json(control.next());
  });
  app.post('/control/reset', (_req, res) => {
    res.json(control.reset());
  });
  app.post('/control/step/:index', (req, res) => {
    res.json(control.goTo(Number(req.params.index)));
  });

  return { app, control };
}
