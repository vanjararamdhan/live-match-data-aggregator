import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { migrate } from '../../src/db/migrate.js';
import { createPool } from '../../src/db/pool.js';
import { seedMatch, type MatchSeed } from '../../src/db/seed.js';

export const ADMIN_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:5433/postgres';

export const MATCH: MatchSeed = {
  id: 'match-1001',
  name: 'Test T20 Match',
  primaryProvider: 'provider-a',
  providerMatchIds: { 'provider-a': 'a-match-1001', 'provider-b': 'b-match-1001' },
};

export interface TestDatabase {
  url: string;
  pool: pg.Pool;
  /** Drops and recreates the schema, then seeds the default match. */
  reset: (seed?: MatchSeed) => Promise<void>;
  /** Closes the pool without dropping the database, as a crash would. */
  disconnect: () => Promise<void>;
  /** Reconnects to the same database, as a restart would. */
  reconnect: () => Promise<pg.Pool>;
  drop: () => Promise<void>;
}

/** Creates an isolated database so test files never collide. */
export async function createTestDatabase(label: string): Promise<TestDatabase> {
  const name = `lma_${label}_${randomUUID().replaceAll('-', '')}`.slice(0, 63);
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  // The name is generated above, never user input; identifiers cannot be bound.
  await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();

  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  let pool = createPool({ connectionString: url.href, max: 8 });

  const database: TestDatabase = {
    url: url.href,
    get pool() {
      return pool;
    },
    reset: async (seed = MATCH) => {
      await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
      await migrate(pool);
      await seedMatch(pool, seed);
    },
    disconnect: () => pool.end(),
    reconnect: async () => {
      pool = createPool({ connectionString: url.href, max: 8 });
      return pool;
    },
    drop: async () => {
      await pool.end().catch(() => undefined);
      const client = new pg.Client({ connectionString: ADMIN_URL });
      await client.connect();
      await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await client.end();
    },
  };
  return database;
}
