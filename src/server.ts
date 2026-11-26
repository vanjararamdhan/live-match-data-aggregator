import { pino } from 'pino';
import { buildApp } from './app.js';
import type { Config } from './config.js';
import { migrate } from './db/migrate.js';
import { createPool } from './db/pool.js';
import { seedMatch } from './db/seed.js';
import { isTransientStorageError } from './http/errors.js';
import { ProviderBPoller } from './providers/poller.js';
import { IngestionService } from './services/ingestion-service.js';

const STARTUP_ATTEMPTS = 15;
const STARTUP_RETRY_MS = 1_000;

export interface RunningServer {
  url: string;
  close: () => Promise<void>;
}

/** Wires storage, HTTP and polling together and starts them. */
export async function startServer(config: Config): Promise<RunningServer> {
  const logger = pino({ level: config.LOG_LEVEL });
  const pool = createPool({
    connectionString: config.DATABASE_URL,
    max: config.DB_POOL_MAX,
    onIdleError: (error) => logger.error({ err: error }, 'idle database connection failed'),
  });

  try {
    await retryWhileStarting(
      async () => {
        await migrate(pool);
        await seedMatch(pool, {
          id: config.MATCH_ID,
          name: config.MATCH_NAME,
          primaryProvider: config.PRIMARY_PROVIDER,
          providerMatchIds: {
            'provider-a': config.PROVIDER_A_MATCH_ID,
            'provider-b': config.PROVIDER_B_MATCH_ID,
          },
        });
      },
      (error) => logger.warn({ err: error }, 'database not ready; retrying'),
    );

    const poller = config.POLL_ENABLED
      ? new ProviderBPoller({
          baseUrl: config.PROVIDER_B_BASE_URL,
          providerMatchId: config.PROVIDER_B_MATCH_ID,
          intervalMs: config.POLL_INTERVAL_MS,
          timeoutMs: config.POLL_TIMEOUT_MS,
          ingestion: new IngestionService(pool),
          logger,
        })
      : null;

    const app = await buildApp({
      pool,
      logger: { level: config.LOG_LEVEL },
      docsEnabled: config.DOCS_ENABLED,
      rateLimitPerMinute: config.RATE_LIMIT_PER_MINUTE,
      trustProxy: config.TRUST_PROXY,
      pollerHealth: (providerMatchId) =>
        providerMatchId === config.PROVIDER_B_MATCH_ID ? (poller?.getHealth() ?? null) : null,
    });
    let url: string;
    try {
      url = await app.listen({ host: config.HOST, port: config.PORT });
    } catch (error) {
      await app.close();
      throw error;
    }
    poller?.start();

    return {
      url,
      close: async () => {
        await poller?.stop();
        await app.close();
        await pool.end();
      },
    };
  } catch (error) {
    await pool.end();
    throw error;
  }
}

async function retryWhileStarting(
  work: () => Promise<void>,
  onRetry: (error: unknown) => void,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= STARTUP_ATTEMPTS || !isTransientStorageError(error)) throw error;
      onRetry(error);
      await new Promise((resolve) => setTimeout(resolve, STARTUP_RETRY_MS));
    }
  }
}
