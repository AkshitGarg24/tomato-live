import { types } from 'node:util';
import { DrizzleQueryError } from 'drizzle-orm/errors';

const CODES = new Set<unknown>([
  // From Postgres: no lock within the time limit; a deadlock or serialization error, which
  // inTransaction() has already repeated; too many connections; starting up or shutting down.
  '55P03',
  '40P01',
  '40001',
  '53300',
  '57P03',
  // From Node, only while connecting.
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

// From pg-pool, which gives these errors no code: all connections are in use, or Postgres accepts
// the connection but does not answer.
const MESSAGES = new Set([
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
]);

/** The pool gave no connection for a transaction. Drizzle wraps this error only for single queries. */
export class NoConnectionError extends Error {
  constructor(cause: unknown) {
    super('No database connection', { cause });
    this.name = 'NoConnectionError';
  }
}

/**
 * True when Postgres was too busy or not reachable, and surely nothing was saved. The client gets a
 * 503 and can try again. A connection that is lost during a query is not such an error, because the
 * change may have been saved.
 */
export function isDatabaseUnavailable(error: unknown): boolean {
  // An unreachable Redis or OpenAI has the same codes, but is not a problem of the database.
  if (!(error instanceof DrizzleQueryError || error instanceof NoConnectionError)) return false;
  for (let current = error.cause; types.isNativeError(current); current = current.cause) {
    if ('code' in current && CODES.has(current.code)) return true;
    if (MESSAGES.has(current.message)) return true;
  }
  return false;
}
