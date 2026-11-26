import pg from 'pg';

export interface PoolOptions {
  connectionString: string;
  max?: number;
  onIdleError?: (error: Error) => void;
}

export function createPool({ connectionString, max = 10, onIdleError }: PoolOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max,
    connectionTimeoutMillis: 3_000,
    statement_timeout: 5_000,
    idle_in_transaction_session_timeout: 10_000,
  });
  // Without a listener, an idle connection dropped by the server would crash the process.
  pool.on('error', (error) => onIdleError?.(error));
  return pool;
}
