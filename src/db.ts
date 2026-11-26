import mysql, { type Pool, type PoolConnection } from 'mysql2/promise';
import { config } from './config';

let pool: Pool | null = null;

export function getPool(): Pool {
  if (!pool) {
    pool = mysql.createPool({
      ...config.db,
      connectionLimit: 10,
      // Store and read DATETIME values as UTC, whatever the machine's timezone is.
      timezone: 'Z',
    });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

// Runs `work` in a transaction and commits, or rolls back if it throws.
//
// READ COMMITTED matters here. Writers wait on a row lock (see ingest.ts) and
// then read the current score. With MySQL's default REPEATABLE READ, that read
// could come from a snapshot taken before the lock was granted, and miss the
// write the previous lock holder just committed.
export async function withTransaction<T>(work: (conn: PoolConnection) => Promise<T>): Promise<T> {
  const conn = await getPool().getConnection();
  try {
    await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await conn.beginTransaction();
    const result = await work(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

// ball_id and delivery_id use a binary collation so "B1" and "b1" are different
// ids, as they would be for the provider.
const TABLES = [
  `CREATE TABLE IF NOT EXISTS matches (
    id               VARCHAR(64)  NOT NULL PRIMARY KEY,
    name             VARCHAR(200) NOT NULL,
    primary_provider VARCHAR(20)  NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS provider_matches (
    provider          VARCHAR(20) NOT NULL,
    provider_match_id VARCHAR(64) NOT NULL,
    match_id          VARCHAR(64) NOT NULL,
    PRIMARY KEY (provider, provider_match_id),
    UNIQUE KEY uq_match_provider (match_id, provider),
    FOREIGN KEY (match_id) REFERENCES matches (id)
  )`,

  // Latest snapshot per match per provider.
  `CREATE TABLE IF NOT EXISTS scores (
    match_id      VARCHAR(64) NOT NULL,
    provider      VARCHAR(20) NOT NULL,
    sequence      BIGINT      NOT NULL,
    revision      INT         NOT NULL,
    status        VARCHAR(20) NOT NULL,
    innings       INT         NOT NULL,
    runs          INT         NOT NULL,
    wickets       INT         NOT NULL,
    overs         VARCHAR(20) NOT NULL,
    provider_time DATETIME(3) NULL,
    updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (match_id, provider),
    FOREIGN KEY (match_id) REFERENCES matches (id)
  )`,

  // Latest revision of each ball, per provider.
  `CREATE TABLE IF NOT EXISTS commentary (
    match_id    VARCHAR(64)  NOT NULL,
    provider    VARCHAR(20)  NOT NULL,
    ball_id     VARCHAR(100) COLLATE utf8mb4_0900_bin NOT NULL,
    sequence    BIGINT       NOT NULL,
    revision    INT          NOT NULL,
    innings     INT          NOT NULL,
    over_no     INT          NOT NULL,
    ball_no     INT          NOT NULL,
    text        TEXT         NOT NULL,
    occurred_at DATETIME(3)  NULL,
    updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (match_id, provider, ball_id),
    KEY idx_commentary_order (match_id, provider, sequence),
    FOREIGN KEY (match_id) REFERENCES matches (id)
  )`,

  // Every push deliveryId we have processed, so a retry is not applied twice.
  `CREATE TABLE IF NOT EXISTS deliveries (
    provider    VARCHAR(20)  NOT NULL,
    delivery_id VARCHAR(100) COLLATE utf8mb4_0900_bin NOT NULL,
    match_id    VARCHAR(64)  NOT NULL,
    received_at DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (provider, delivery_id)
  )`,
];

// Creates the tables if they don't exist and upserts the configured match.
// Safe to run on every start, which is what keeps restarts simple.
export async function setupDatabase(): Promise<void> {
  const db = getPool();
  for (const sql of TABLES) {
    await db.query(sql);
  }

  const { match } = config;
  await db.query(
    `INSERT INTO matches (id, name, primary_provider) VALUES (?, ?, ?) AS new
     ON DUPLICATE KEY UPDATE name = new.name, primary_provider = new.primary_provider`,
    [match.id, match.name, match.primaryProvider],
  );
  await db.query(
    `INSERT IGNORE INTO provider_matches (provider, provider_match_id, match_id)
     VALUES ('provider-a', ?, ?), ('provider-b', ?, ?)`,
    [match.providerAMatchId, match.id, match.providerBMatchId, match.id],
  );
}
