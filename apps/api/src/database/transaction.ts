import { DrizzleQueryError } from 'drizzle-orm/errors';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PgTransactionConfig } from 'drizzle-orm/pg-core';
import { DatabaseError } from 'pg';
import type { Database, DatabaseOrTransaction } from './connect-database';
import { NoConnectionError } from './unavailable';

const MAX_REPETITIONS = 3;
const DEADLOCK = '40P01';
const SERIALIZATION_FAILURE = '40001';

type Work<T> = (tx: DatabaseOrTransaction) => Promise<T>;

/** For reading with several queries: all of them see the data of the same moment. */
export const ONE_SNAPSHOT: PgTransactionConfig = {
  isolationLevel: 'repeatable read',
  accessMode: 'read only',
};

/**
 * Saves everything that the work changes, or nothing. After a deadlock or serialization error, the
 * work runs again from the start (D32), so it must not do anything outside Postgres. All its queries
 * must use tx: a query on the pool would wait for a second connection.
 */
export async function inTransaction<T>(
  database: Database,
  work: Work<T>,
  config?: PgTransactionConfig,
): Promise<T> {
  for (let repetitions = 0; ; repetitions++) {
    try {
      return await runOnce(database, work, config);
    } catch (error) {
      if (repetitions === MAX_REPETITIONS || !canRepeat(error)) throw error;
    }
  }
}

/**
 * Not database.transaction(): when BEGIN fails, Drizzle never gives the connection back. After ten
 * such failures the pool would be empty until the app restarts.
 */
async function runOnce<T>(
  { $client: pool }: Database,
  work: Work<T>,
  config?: PgTransactionConfig,
): Promise<T> {
  const client = await pool.connect().catch((error: unknown) => {
    throw new NoConnectionError(error);
  });
  // The pool listens only to unused connections. Without a listener, Node exits when Postgres closes
  // this one. The running or next query fails as well, and that error is reported.
  const ignore = () => undefined;
  client.on('error', ignore);

  let isBroken = false;
  try {
    return await drizzle({ client }).transaction(work, config);
  } catch (error) {
    isBroken = hasNoAnswer(error);
    throw error;
  } finally {
    // A broken connection is closed. Its transaction could still be open, and the next user of the
    // connection would continue it.
    client.release(isBroken);
    client.off('error', ignore);
  }
}

function canRepeat(error: unknown): boolean {
  const cause = error instanceof DrizzleQueryError ? error.cause : undefined;
  return (
    cause instanceof DatabaseError &&
    (cause.code === DEADLOCK || cause.code === SERIALIZATION_FAILURE)
  );
}

/** A query failed, but not because Postgres refused it: the connection was lost or is too slow. */
function hasNoAnswer(error: unknown): boolean {
  return error instanceof DrizzleQueryError && !(error.cause instanceof DatabaseError);
}
