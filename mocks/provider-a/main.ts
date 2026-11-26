import { parseArgs } from 'node:util';
import { isScenarioName, scenarios } from './scenarios.js';
import { sendTimeline } from './sender.js';

const { values } = parseArgs({
  options: {
    url: { type: 'string' },
    scenario: { type: 'string', default: 'full' },
    'match-id': { type: 'string' },
    'delay-ms': { type: 'string' },
    help: { type: 'boolean', default: false },
  },
});

const url =
  values.url ??
  process.env.AGGREGATOR_WEBHOOK_URL ??
  'http://localhost:3000/api/v1/webhooks/provider-a';
const matchId = values['match-id'] ?? process.env.PROVIDER_A_MATCH_ID ?? 'a-match-1001';
const delayMs = Number(values['delay-ms'] ?? process.env.PUSH_DELAY_MS ?? 500);
const scenario = values.scenario;

if (values.help || !isScenarioName(scenario) || !Number.isFinite(delayMs) || delayMs < 0) {
  console.log(
    'Usage: npm run mock:a -- [--url URL] [--scenario NAME] [--match-id ID] [--delay-ms N]\n' +
      `Scenarios: ${Object.keys(scenarios).join(', ')}`,
  );
  process.exit(values.help ? 0 : 1);
}

console.log(`Sending scenario "${scenario}" for ${matchId} to ${url}`);
sendTimeline(scenarios[scenario](matchId), { url, delayMs, log: console.log }).then(
  (results) => console.log(`Done: ${results.length} deliveries acknowledged.`),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
