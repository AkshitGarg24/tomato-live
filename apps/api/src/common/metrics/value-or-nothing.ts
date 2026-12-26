import { withTimeout } from '../with-timeout';

// As long as a Redis command may take. A Postgres that does not answer would need twice as long.
const LIMIT_MS = 5_000;

/**
 * For metrics that are read from Redis or Postgres. Without them the value is unknown, but all other
 * metrics must still be returned.
 */
export async function valueOrNothing<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await withTimeout(read(), LIMIT_MS);
  } catch {
    return undefined;
  }
}
