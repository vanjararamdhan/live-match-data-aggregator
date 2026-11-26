import { createApp } from './app';
import { config } from './config';
import { closePool, setupDatabase } from './db';
import { startPoller } from './poller';

async function main() {
  await setupDatabase();

  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`Aggregator listening on http://localhost:${config.port}`);
  });

  let stopPoller: (() => Promise<void>) | null = null;
  if (config.poller.enabled) {
    stopPoller = startPoller({
      baseUrl: config.poller.baseUrl,
      providerMatchId: config.match.providerBMatchId,
      intervalMs: config.poller.intervalMs,
      timeoutMs: config.poller.timeoutMs,
    });
    console.log(
      `Polling provider B at ${config.poller.baseUrl} every ${config.poller.intervalMs}ms`,
    );
  }

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('Shutting down...');
    await stopPoller?.();
    // Stop taking new requests and wait for in-flight ones before closing the DB.
    await new Promise((resolve) => server.close(resolve));
    await closePool();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});
