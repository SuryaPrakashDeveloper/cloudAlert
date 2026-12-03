import pg from 'pg';
import type { PoolClient } from 'pg';

const globals = globalThis as typeof globalThis & { cloudAlertPool?: pg.Pool };

export function database(): pg.Pool {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  return globals.cloudAlertPool ??= new pg.Pool({
    connectionString: process.env.DATABASE_URL, max: 4, connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000
  }).on('error', (error: Error) => console.error('Idle database connection failed:', error.message));
}

export async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await database().connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}

export async function endDatabase(): Promise<void> {
  const pool = globals.cloudAlertPool;
  delete globals.cloudAlertPool;
  if (pool) await pool.end();
}
