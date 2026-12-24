import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';
import { Logger } from 'pino';
import { describeError, StartupError } from '../common/errors/startup-error';

/** Any fixed number works, but every version of the app must use the same one. */
export const MIGRATION_LOCK = 20_261_224;

const MIGRATIONS_FOLDER = join(__dirname, 'migrations');
const CONNECT_TIMEOUT_MS = 5_000;
const LOCK_TIMEOUT_MS = 60_000;
const LOCK_NOT_AVAILABLE = '55P03';

/** One entry of meta/_journal.json, the list of migrations that drizzle-kit writes. */
interface Migration {
  tag: string;
  /** Creation time in milliseconds. Drizzle stores it as created_at when it applies the file. */
  when: number;
}

/**
 * Applies the missing migrations in one transaction, or throws a StartupError and changes no table.
 * Several processes can call this at once: one migrates, the others wait and find nothing to do.
 */
export async function runMigrations(
  url: string,
  logger: Logger,
  lockTimeoutMs = LOCK_TIMEOUT_MS,
): Promise<void> {
  const client = await connect(url, lockTimeoutMs);
  try {
    // Postgres releases the lock when this connection closes, even after a crash.
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
    const missing = await findMissingMigrations(client);
    await migrate(drizzle({ client }), { migrationsFolder: MIGRATIONS_FOLDER });
    logger.info(
      { applied: missing.map(({ tag }) => tag) },
      missing.length > 0 ? 'Migrations applied' : 'Database is up to date',
    );
  } catch (error) {
    if (error instanceof StartupError) throw error;
    throw new StartupError(`Migration failed: ${describeFailure(error, lockTimeoutMs)}`);
  } finally {
    await client.end();
  }
}

/** One connection of its own, without the app's query time limit: a migration may take longer. */
async function connect(url: string, lockTimeoutMs: number): Promise<Client> {
  try {
    const client = new Client({
      connectionString: url,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      lock_timeout: lockTimeoutMs,
    });
    // Without this listener, a lost connection ends the process with a stack trace. The running
    // query fails as well, and that error is reported.
    client.on('error', () => undefined);
    await client.connect();
    return client;
  } catch (error) {
    // The original error is not attached, because it can contain the URL with the password.
    throw new StartupError(`Cannot connect to Postgres (DATABASE_URL): ${describeError(error)}`);
  }
}

async function findMissingMigrations(client: Client): Promise<Migration[]> {
  const journal = readFileSync(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8');
  const { entries } = JSON.parse(journal) as { entries: Migration[] };
  const applied = await readAppliedTimes(client);
  const missing = entries.filter(({ when }) => !applied.includes(when));

  // Drizzle only applies files that are newer than the newest applied one, and ignores the others
  // without an error. This happens when two branches each add a migration.
  const newest = Math.max(...applied);
  const skipped = missing.filter(({ when }) => when <= newest);
  if (skipped.length > 0) {
    throw new StartupError(
      `Migrations older than the newest applied one would be skipped: ${skipped.map(({ tag }) => tag).join(', ')}. Generate them again.`,
    );
  }
  return missing;
}

async function readAppliedTimes(client: Client): Promise<number[]> {
  // Drizzle creates this table during the first migration.
  const { rows: tables } = await client.query<{ exists: boolean }>(
    `SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS exists`,
  );
  if (!tables[0]?.exists) return [];

  const { rows } = await client.query<{ created_at: string }>(
    'SELECT created_at FROM drizzle.__drizzle_migrations',
  );
  return rows.map(({ created_at }) => Number(created_at));
}

function describeFailure(error: unknown, lockTimeoutMs: number): string {
  // Drizzle's own message is the whole SQL statement. The reason from Postgres is the cause.
  const reason = error instanceof DrizzleQueryError ? error.cause : error;
  if (reason instanceof Error && 'code' in reason && reason.code === LOCK_NOT_AVAILABLE) {
    return `waited longer than ${lockTimeoutMs} ms for a lock. Another migration or a long transaction may still be running`;
  }
  return describeError(reason);
}
