import { readFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import type { Config } from './config.js';

export interface Queryable {
  query<T extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface Database extends Queryable {
  transaction<T>(run: (query: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function openDatabase(config: Config): Promise<Database> {
  const schema = await readFile(new URL('../../db/schema.sql', import.meta.url), 'utf8');
  if (!config.DATABASE_URL) {
    const directory = config.LOCAL_DATA_DIR === 'memory://' ? 'memory://' : resolve(config.LOCAL_DATA_DIR);
    if (directory !== 'memory://') await mkdir(dirname(directory), { recursive: true });
    const local = new PGlite(directory);
    try {
      await local.transaction(async (tx) => { await tx.exec(schema); });
      return {
        query: (sql, params) => local.query(sql, params),
        transaction: (run) => local.transaction(run),
        close: () => local.close(),
      };
    } catch (error) {
      await local.close().catch(() => undefined);
      throw error;
    }
  }

  const url = new URL(config.DATABASE_URL);
  for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert']) url.searchParams.delete(key);
  const pool = new pg.Pool({
    connectionString: url.href,
    ssl: { rejectUnauthorized: true, ca: config.DATABASE_CA?.replaceAll('\\n', '\n') },
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    idle_in_transaction_session_timeout: 10_000,
    max: 8,
  });
  pool.on('error', (error) => console.error('idle_pool_error', { code: 'code' in error ? error.code : error.name }));
  const database: Database = {
    query: (sql, params) => pool.query(sql, params),
    transaction: async <T>(run: (query: Queryable) => Promise<T>) => {
      const client = await pool.connect();
      const query: Queryable = { query: (sql, params) => client.query(sql, params) };
      let releaseError: Error | undefined;
      try {
        await client.query('BEGIN');
        const result = await run(query);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          releaseError = rollbackError as Error;
        }
        throw error;
      } finally {
        client.release(releaseError);
      }
    },
    close: () => pool.end(),
  };
  try {
    await database.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(12101210)');
      await tx.query(schema);
    });
    return database;
  } catch (error) {
    await database.close();
    throw error;
  }
}
