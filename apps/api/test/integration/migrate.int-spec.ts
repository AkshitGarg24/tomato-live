import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import * as argon2 from 'argon2';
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
async function runProgram(databaseUrl = url, admin: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, [MIGRATE], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: databaseUrl,
      REDIS_URL: 'redis://localhost',
      JWT_SECRET: 'j'.repeat(32),
      WEBHOOK_SECRET: 'webhook-secret',
      // Otherwise the program would take them from the developer's own .env file.
      ADMIN_EMAIL: '',
      ADMIN_PASSWORD: '',
      ...admin,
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

describe('the first admin', () => {
  const ADMIN = { ADMIN_EMAIL: 'Ops@Example.com', ADMIN_PASSWORD: 'first-password' };

  interface UserRow {
    email: string;
    password_hash: string;
    name: string;
    role: string;
  }

  async function userRows(): Promise<UserRow[]> {
    const { rows } = await client.query<UserRow>(
      'SELECT email, password_hash, name, role FROM users',
    );
    return rows;
  }

  it('is created once, and a later run does not change it', async () => {
    const first = await runProgram(url, ADMIN);
    const created = await userRows();

    expect(first.exitCode).toBe(0);
    expect(first.output).toContain('First admin created');
    expect(created).toEqual([
      {
        email: 'ops@example.com',
        password_hash: expect.any(String) as string,
        name: 'Admin',
        role: 'admin',
      },
    ]);
    expect(await argon2.verify(created[0]!.password_hash, 'first-password')).toBe(true);

    const second = await runProgram(url, { ...ADMIN, ADMIN_PASSWORD: 'second-password' });

    expect(second.exitCode).toBe(0);
    expect(second.output).toContain('The admin already exists');
    expect(await userRows()).toEqual(created);
    expect(first.output + second.output).not.toMatch(/first-password|second-password|argon2|ops@/i);
  });

  it('is created once when two programs run at the same time', async () => {
    await runProgram();
    const results = await Promise.all([runProgram(url, ADMIN), runProgram(url, ADMIN)]);

    expect(results.map(({ exitCode }) => exitCode)).toEqual([0, 0]);
    expect(await userRows()).toHaveLength(1);
  });

  it('is skipped when the variables are not set', async () => {
    expect((await runProgram()).exitCode).toBe(0);
    expect(await userRows()).toEqual([]);
  });

  it('stops before the database changes when only one variable is set', async () => {
    const { exitCode, output } = await runProgram(url, { ADMIN_PASSWORD: 'first-password' });

    expect(exitCode).toBe(1);
    expect(output).toContain('ADMIN_EMAIL and ADMIN_PASSWORD must be set together');
    expect(output).not.toContain('first-password');
    expect(await tableNames()).toEqual([]);
  });

  it('never promotes an existing account', async () => {
    await runProgram();
    await client.query(
      `INSERT INTO users (email, name, role) VALUES ('ops@example.com', 'Asha', 'customer')`,
    );
    const { exitCode, output } = await runProgram(url, ADMIN);

    expect(exitCode).toBe(1);
    expect(output).toContain('ADMIN_EMAIL belongs to a user who is not an admin.');
    expect(output).not.toContain('first-password');
    expect(await userRows()).toMatchObject([{ role: 'customer', password_hash: null }]);
  });

  it('does not print the values of a failed query', async () => {
    await runProgram();
    await client.query(`ALTER TABLE users ADD CONSTRAINT no_admin CHECK (role <> 'admin')`);
    const { exitCode, output } = await runProgram(url, ADMIN);

    expect(exitCode).toBe(1);
    expect(output).toContain('Creating the first admin failed: new row for relation "users"');
    expect(output).not.toMatch(/first-password|argon2|ops@/i);
  });
});
