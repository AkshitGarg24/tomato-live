// Fails when the TypeScript schema contains a change that has no migration, or when the SQL file of a
// migration is missing. Needs no database.
// It compares the schema with drizzle-kit's snapshots in migrations/meta, so it does not notice an
// SQL file that was edited by hand. The integration tests cover the constraints in the real SQL.
// Usage: node scripts/check-migrations.mjs [path to the migrations folder]
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONFIG_URL = new URL('../apps/api/drizzle.config.ts', import.meta.url);
const NO_CHANGES = 'No schema changes, nothing to migrate';

const configPath = fileURLToPath(CONFIG_URL);
const apiFolder = dirname(configPath);
const { default: config } = await import(CONFIG_URL.href);
const migrationsFolder = process.argv[2]
  ? resolve(process.argv[2])
  : resolve(apiFolder, config.out);

/** Lets drizzle-kit write the missing migration into a copy, so that the repository never changes. */
function generateInto(folder) {
  const out = join(folder, 'migrations');
  cpSync(migrationsFolder, out, { recursive: true });
  const temporaryConfig = join(folder, 'drizzle.config.json');
  // drizzle-kit cannot read snapshots from an absolute path.
  writeFileSync(temporaryConfig, JSON.stringify({ ...config, out: relative(apiFolder, out) }));

  const drizzleKit = join(dirname(createRequire(configPath).resolve('drizzle-kit')), 'bin.cjs');
  const result = spawnSync(
    process.execPath,
    [drizzleKit, 'generate', '--config', temporaryConfig],
    // Without a terminal it reports an error instead of waiting for an answer.
    { cwd: apiFolder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  if (result.error) throw result.error;

  const existing = readdirSync(migrationsFolder);
  const missingSql = readdirSync(out)
    .filter((name) => name.endsWith('.sql') && !existing.includes(name))
    .map((name) => readFileSync(join(out, name), 'utf8'));
  return { output: result.stdout + result.stderr, missingSql };
}

/** drizzle-kit reads only the snapshots, so it does not notice a missing SQL file. */
function findMissingFiles() {
  const journal = readFileSync(join(migrationsFolder, 'meta/_journal.json'), 'utf8');
  const existing = readdirSync(migrationsFolder);
  return JSON.parse(journal)
    .entries.map(({ tag }) => `${tag}.sql`)
    .filter((name) => !existing.includes(name));
}

const temporaryFolder = mkdtempSync(join(tmpdir(), 'check-migrations-'));
try {
  const missingFiles = findMissingFiles();
  if (missingFiles.length > 0) {
    throw new Error(`these files are in the journal but do not exist: ${missingFiles.join(', ')}`);
  }
  const { output, missingSql } = generateInto(temporaryFolder);
  // Not the exit code: drizzle-kit also exits with 0 after most errors, and when it wants to ask
  // whether a column was renamed.
  if (output.includes(NO_CHANGES)) {
    console.log('The migrations match the schema.');
  } else {
    process.exitCode = 1;
    console.error(
      missingSql.length > 0
        ? `The schema has changes without a migration:\n\n${missingSql.join('\n')}\n`
        : `drizzle-kit could not compare the schema with the migrations:\n\n${output.trim()}\n`,
    );
    console.error('To create a missing migration: npm run db:generate -- --name <name>');
  }
} catch (error) {
  process.exitCode = 1;
  console.error(`Cannot check ${migrationsFolder}: ${error.message}`);
} finally {
  rmSync(temporaryFolder, { recursive: true, force: true });
}
