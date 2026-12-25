import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from 'pg';
import { createLogger } from '../../src/common/logger/logger';
import { MIGRATION_LOCK, runMigrations } from '../../src/database/run-migrations';
import { createEmptyDatabase } from './setup/test-database';

// npm run test:integration builds this file first.
const MIGRATE = join(__dirname, '../../dist/migrate.js');
const JOURNAL = join(__dirname, '../../src/database/migrations/meta/_journal.json');
const TAGS = (
  JSON.parse(readFileSync(JOURNAL, 'utf8')) as { entries: { tag: string }[] }
).entries.map(({ tag }) => tag);
const ALL_TABLES = [
  'idempotency_keys',
  'menu_items',
  'offers',
  'order_events',
  'order_items',
  'orders',
  'payments',
  'restaurants',
  'riders',
  'support_interactions',
  'users',
  'webhook_events',
];

let url: string;
let client: Client;

beforeEach(async () => {
  url = await createEmptyDatabase();
  client = new Client({ connectionString: url });
  await client.connect();
});
afterEach(() => client.end());

/** Runs the built program, as the hosting platform does. */
async function runProgram(databaseUrl = url) {
  const child = spawn(process.execPath, [MIGRATE], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: databaseUrl,
      REDIS_URL: 'redis://localhost',
      JWT_SECRET: 'j'.repeat(32),
      WEBHOOK_SECRET: 'webhook-secret',
    },
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const [exitCode] = (await once(child, 'close')) as [number | null];
  return { exitCode, output };
}

async function tableNames(): Promise<string[]> {
  const { rows } = await client.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  );
  return rows.map(({ tablename }) => tablename);
}

async function appliedCount(): Promise<number> {
  const { rows } = await client.query('SELECT 1 FROM drizzle.__drizzle_migrations');
  return rows.length;
}

async function waitForLockQueue(length: number): Promise<void> {
  const deadline = performance.now() + 20_000;
  const waiting = async () => {
    const { rows } = await client.query(
      `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
       AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
    );
    return rows.length;
  };
  while ((await waiting()) < length) {
    if (performance.now() > deadline) throw new Error('Waited too long');
    await sleep(20);
  }
}

it('creates all tables in an empty database, and changes nothing the second time', async () => {
  const first = await runProgram();
  const tables = await tableNames();

  expect(first.exitCode).toBe(0);
  expect(JSON.parse(first.output)).toMatchObject({ message: 'Migrations applied', applied: TAGS });
  expect(tables).toEqual(ALL_TABLES);
  expect(await appliedCount()).toBe(TAGS.length);

  const second = await runProgram();

  expect(second.exitCode).toBe(0);
  expect(JSON.parse(second.output)).toMatchObject({
    message: 'Database is up to date',
    applied: [],
  });
  expect(await tableNames()).toEqual(tables);
  expect(await appliedCount()).toBe(TAGS.length);
});

it('applies each migration once when two programs run at the same time', async () => {
  await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
  const programs = [runProgram(), runProgram()];
  // Both have started and wait, so they really compete once the lock is free.
  await waitForLockQueue(2);
  await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK]);
  const results = await Promise.all(programs);

  expect(results.map(({ exitCode }) => exitCode)).toEqual([0, 0]);
  expect(
    results.map(({ output }) => (JSON.parse(output) as { message: string }).message).sort(),
  ).toEqual(['Database is up to date', 'Migrations applied']);
  expect(await appliedCount()).toBe(TAGS.length);
});

it('saves nothing when a statement fails', async () => {
  // The first migration creates its users table after the other tables.
  await client.query('CREATE TABLE users (id int)');
  const { exitCode, output } = await runProgram();

  expect(exitCode).toBe(1);
  expect(output).toBe('Migration failed: relation "users" already exists\n');
  expect(await tableNames()).toEqual(['users']);
  expect(await appliedCount()).toBe(0);
});

it('refuses a migration that Drizzle would skip', async () => {
  await client.query(`
    CREATE SCHEMA drizzle;
    CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);
    INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('newer', 9999999999999);
  `);
  const { exitCode, output } = await runProgram();

  expect(exitCode).toBe(1);
  expect(output).toContain(`would be skipped: ${TAGS.join(', ')}.`);
  expect(await tableNames()).toEqual([]);
  expect(await appliedCount()).toBe(1);
});

it('accepts a database that is newer than the code, so an older version can be deployed', async () => {
  await runProgram();
  const tables = await tableNames();
  await client.query(
    `INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('newer', 9999999999999)`,
  );
  const { exitCode, output } = await runProgram();

  expect(exitCode).toBe(0);
  expect(JSON.parse(output)).toMatchObject({ message: 'Database is up to date', applied: [] });
  expect(await tableNames()).toEqual(tables);
  expect(await appliedCount()).toBe(TAGS.length + 1);
});

it('never prints the password', async () => {
  const wrong = new URL(url);
  wrong.password = 'hidden-password';
  const { exitCode, output } = await runProgram(wrong.toString());

  expect(exitCode).toBe(1);
  expect(output).toBe(
    'Cannot connect to Postgres (DATABASE_URL): password authentication failed for user "tomato"\n',
  );
});

it('gives up when the lock never becomes free', async () => {
  await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
  const logger = createLogger({ write: () => undefined });

  await expect(runMigrations(url, logger, 200)).rejects.toThrow(
    'Migration failed: waited longer than 200 ms for a lock.',
  );
  expect(await tableNames()).toEqual([]);
});
