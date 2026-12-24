import { randomUUID } from 'node:crypto';
import { Client } from 'pg';

const TEMPLATE = 'tomato_template';

// Test files run in parallel, so each file that needs tables uses a database of its own. The
// databases are not deleted, because the container is removed after the run.

/** A new database without tables. Returns its URL. */
export function createEmptyDatabase(): Promise<string> {
  return createDatabase(randomName());
}

/** A new database with all tables and no rows. Returns its URL. */
export function createTestDatabase(): Promise<string> {
  return createDatabase(randomName(), TEMPLATE);
}

/** The database that createTestDatabase() copies. Postgres refuses the copy while it is in use. */
export function createTemplateDatabase(): Promise<string> {
  return createDatabase(TEMPLATE);
}

function randomName(): string {
  return `test_${randomUUID()}`;
}

async function createDatabase(name: string, template = 'template1'): Promise<string> {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await client.query(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
  } finally {
    await client.end();
  }
  url.pathname = name;
  return url.toString();
}
