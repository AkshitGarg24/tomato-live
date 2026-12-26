import { drizzle, NodePgDatabase, NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { Logger } from 'pino';
import { describeError, StartupError } from '../common/errors/startup-error';
import { withTimeout } from '../common/with-timeout';

/** Injection token: constructor(@Inject(DATABASE) private readonly database: Database). */
export const DATABASE = Symbol('DATABASE');

/** Drizzle for queries. $client is the connection pool below it. */
export type Database = NodePgDatabase & { $client: Pool };

/** For methods that can also be part of a transaction which another module has started. */
export type DatabaseOrTransaction = PgDatabase<NodePgQueryResultHKT>;

const MAX_CONNECTIONS = 10;
const CONNECT_TIMEOUT_MS = 5_000;
// How long a query waits for a row that another transaction has locked. Shorter than the limit below,
// so that the client learns that it can try again (503).
const LOCK_TIMEOUT_MS = 5_000;
// Postgres cancels a slow query itself, so that its transaction can be rolled back.
const STATEMENT_TIMEOUT_MS = 8_000;
// Only for a Postgres that does not answer at all. It must be the longer limit: Node stops waiting,
// but the query continues, and its open transaction could be saved by the connection's next user.
const QUERY_TIMEOUT_MS = 10_000;

/** Connects once, or throws a StartupError that names the variable but never its value. */
export async function connectDatabase(url: string, logger: Logger): Promise<Database> {
  const pool = new Pool({
    connectionString: url,
    max: MAX_CONNECTIONS,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    lock_timeout: LOCK_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    query_timeout: QUERY_TIMEOUT_MS,
  });
  // Without this listener, Node exits when Postgres closes an unused connection. The pool opens a
  // new connection for the next query.
  pool.on('error', (error) => {
    logger.warn({ reason: describeError(error) }, 'Postgres connection lost');
  });

  try {
    const { rows } = await withTimeout(
      pool.query<{ server_version: string }>('SHOW server_version'),
      CONNECT_TIMEOUT_MS,
    );
    logger.info({ version: rows[0]?.server_version }, 'Connected to Postgres');
  } catch (error) {
    void pool.end();
    // The original error is not attached, because it can contain the URL with the password.
    throw new StartupError(`Cannot connect to Postgres (DATABASE_URL): ${describeError(error)}`);
  }
  return drizzle({ client: pool });
}
