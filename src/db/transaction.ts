import type pg from 'pg';

/**
 * Runs `work` in one READ COMMITTED transaction. The conditional upserts rely on
 * that level: `ON CONFLICT DO UPDATE ... WHERE` locks the row and re-checks the
 * condition against the newest committed version.
 */
export async function withTransaction<T>(
  pool: pg.Pool,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch((rollbackError: Error) => {
      broken = rollbackError;
    });
    throw error;
  } finally {
    // Passing an error discards the connection instead of returning it to the pool.
    client.release(broken);
  }
}
