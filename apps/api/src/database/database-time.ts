import { sql } from 'drizzle-orm';
import type { DatabaseOrTransaction } from './connect-database';

/**
 * The current time of Postgres. The clocks of our processes can differ. Not now(), which is the start
 * of the transaction.
 */
export async function databaseTime(database: DatabaseOrTransaction): Promise<Date> {
  const { rows } = await database.execute<{ now: string }>(sql`SELECT clock_timestamp() AS now`);
  return new Date(rows[0]!.now);
}
