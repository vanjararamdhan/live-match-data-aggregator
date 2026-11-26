// Provider A mock: sends one scenario of webhook events to the aggregator.
//
//   npm run mock:a                                  (sends the "full" scenario)
//   npm run mock:a -- --scenario=out-of-order
//   npm run mock:a -- --url=http://localhost:3000/webhooks/provider-a --delay=200
//
// WEBHOOK_URL in the environment also sets the URL.
import 'dotenv/config';
import { scenarios, type PushEvent } from './scenarios';

function getArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

const url = getArg('url') || process.env.WEBHOOK_URL || 'http://localhost:3000/webhooks/provider-a';
const scenarioName = getArg('scenario') || 'full';
const delayMs = Number(getArg('delay') ?? 500);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Like a real provider: retry on network errors and 5xx, always with the same deliveryId.
async function send(event: PushEvent, attempts = 3): Promise<void> {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(event),
      });
      const body = await res.text();
      console.log(`  ${event.deliveryId} -> ${res.status} ${body}`);
      if (res.status < 500) return;
    } catch (err) {
      console.log(`  ${event.deliveryId} -> failed: ${(err as Error).message}`);
    }
    if (attempt < attempts) await sleep(1000);
  }
  console.log(`  ${event.deliveryId} -> giving up after ${attempts} attempts`);
}

async function main() {
  const events = scenarios[scenarioName];
  if (!events) {
    console.error(
      `Unknown scenario "${scenarioName}". Options: ${Object.keys(scenarios).join(', ')}`,
    );
    process.exit(1);
  }

  console.log(`Sending scenario "${scenarioName}" (${events.length} events) to ${url}`);
  for (const event of events) {
    await send(event);
    await sleep(delayMs);
  }
  console.log('Done.');
}

main();
