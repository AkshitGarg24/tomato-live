import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./check-migrations.mjs', import.meta.url));
const realMigrations = fileURLToPath(
  new URL('../apps/api/src/database/migrations', import.meta.url),
);

// The tests change a copy of the migrations, not the schema. A removed migration is the same
// situation as a schema change without a migration.
let temporaryFolder;
let migrations;
let journalPath;

beforeEach(() => {
  temporaryFolder = mkdtempSync(join(tmpdir(), 'check-migrations-test-'));
  migrations = join(temporaryFolder, 'migrations');
  journalPath = join(migrations, 'meta/_journal.json');
  cpSync(realMigrations, migrations, { recursive: true });
});
afterEach(() => {
  rmSync(temporaryFolder, { recursive: true, force: true });
});

function check(...args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** The newest snapshots last. */
function snapshotPaths() {
  return readdirSync(join(migrations, 'meta'))
    .filter((name) => name.endsWith('_snapshot.json'))
    .sort()
    .map((name) => join(migrations, 'meta', name));
}

function removeMigrationsFrom(tag) {
  const journal = readJson(journalPath);
  const index = journal.entries.findIndex((entry) => entry.tag === tag);
  assert.notEqual(index, -1, `${tag} does not exist`);
  for (const removed of journal.entries.splice(index)) {
    rmSync(join(migrations, `${removed.tag}.sql`));
    rmSync(join(migrations, 'meta', `${removed.tag.slice(0, 4)}_snapshot.json`));
  }
  writeFileSync(journalPath, JSON.stringify(journal));
}

test('passes for the real migrations and does not change them', () => {
  const files = () =>
    readdirSync(realMigrations, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .map((path) => [path, readFileSync(path, 'utf8')]);
  const before = files();
  const result = check();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(files(), before);
});

test('fails for a table without a migration, and prints the missing SQL', () => {
  removeMigrationsFrom('0003_payments');
  const result = check(migrations);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CREATE TABLE "payments"/);
  assert.match(result.stderr, /npm run db:generate/);
});

test('fails for a renamed column, where drizzle-kit wants to ask a question', () => {
  const path = snapshotPaths().at(-1);
  const snapshot = readJson(path);
  const { columns } = snapshot.tables['public.menu_items'];
  columns.old_name = { ...columns.name, name: 'old_name' };
  delete columns.name;
  writeFileSync(path, JSON.stringify(snapshot));

  const result = check(migrations);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /could not compare[^]*Interactive prompts require a TTY/);
});

test('fails when two migrations follow the same one, as after merging two branches', () => {
  const [parent, sibling] = snapshotPaths().slice(-2);
  const snapshot = readJson(sibling);
  snapshot.prevId = readJson(parent).prevId;
  writeFileSync(sibling, JSON.stringify(snapshot));

  const result = check(migrations);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /could not compare[^]*collision/);
});

test('fails when the SQL file of a migration is missing', () => {
  rmSync(join(migrations, '0002_offers.sql'));
  const result = check(migrations);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /do not exist: 0002_offers\.sql/);
});

test('fails when the folder does not exist', () => {
  const result = check(join(temporaryFolder, 'missing'));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Cannot check .*missing/);
});
