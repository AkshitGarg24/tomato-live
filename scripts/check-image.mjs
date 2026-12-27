// Checks the built Docker image: its contents, its user, that it creates the tables, and that it starts
// and stops as api and worker.
// Usage: npm run image:build, then npm run check:image. Starts Postgres and Redis from docker-compose.yml.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const IMAGE = 'tomato-live';
// Docker Compose names the network after the project name in docker-compose.yml.
const NETWORK = 'tomato-live_default';
const START_LIMIT_MS = 30_000;
// The public value in .env.example.
const JWT_SECRET_PLACEHOLDER = 'local-development-only-do-not-use-in-production';

// A database of its own, so that the checks never touch the development data.
const DATABASE = `check_image_${randomBytes(6).toString('hex')}`;
const JOURNAL = new URL('../apps/api/src/database/migrations/meta/_journal.json', import.meta.url);

const SETTINGS = {
  DATABASE_URL: `postgres://tomato:tomato@postgres:5432/${DATABASE}`,
  REDIS_URL: 'redis://redis:6379',
  JWT_SECRET: randomBytes(48).toString('hex'),
  WEBHOOK_SECRET: 'whsec_aiopen_r2_test',
};

const containers = [];

function docker(...args) {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  const output = (result.stdout + result.stderr).trim();
  return { status: result.status, stdout: result.stdout, output };
}

/** Like docker(), but any exit code other than 0 is a failure. */
function dockerOk(...args) {
  const { status, output } = docker(...args);
  assert.equal(status, 0, `docker ${args[0]} failed:\n${output}`);
  return output;
}

function envArgs(settings) {
  return Object.entries(settings).flatMap(([name, value]) => ['--env', `${name}=${value}`]);
}

/** Runs one command in a new container and removes the container. */
function runOnce(...command) {
  return docker('run', '--rm', IMAGE, ...command);
}

function runSql(sql) {
  return dockerOk('compose', 'exec', '-T', 'postgres', 'psql', '-U', 'tomato', '-c', sql);
}

/** Runs the migration command like the hosting platform. Returns the names of the applied files. */
function migrate() {
  const { status, stdout, output } = docker(
    'run',
    '--rm',
    '--network',
    NETWORK,
    ...envArgs(SETTINGS),
    IMAGE,
    'node',
    'apps/api/dist/migrate.js',
  );
  assert.equal(status, 0, output);
  // Without stderr, where Docker and Node print warnings.
  return JSON.parse(stdout).applied;
}

/** Starts the image with its own start command and waits for the startup line. */
async function startRole(role) {
  const id = dockerOk(
    'run',
    '--detach',
    '--network',
    NETWORK,
    // A free port on this computer, so that a running "npm run dev" does not matter.
    '--publish',
    '127.0.0.1::3000',
    ...envArgs({ ...SETTINGS, PROCESS_ROLE: role }),
    IMAGE,
  );
  containers.push(id);
  await waitUntil(`${role} to start`, id, () =>
    docker('logs', id).output.includes('Process started'),
  );
  return id;
}

async function waitUntil(what, id, condition) {
  const deadline = performance.now() + START_LIMIT_MS;
  while (!(await condition())) {
    if (!isRunning(id) || performance.now() > deadline) {
      throw new Error(
        `Waited in vain for ${what}. Container output:\n${docker('logs', id).output}`,
      );
    }
    await sleep(200);
  }
}

function isRunning(id) {
  return dockerOk('inspect', '--format', '{{.State.Running}}', id) === 'true';
}

/** docker stop sends SIGTERM, and kills the process if it is still running after the time limit. */
function assertStopsCleanly(id) {
  dockerOk('stop', '-t', '20', id);
  const exitCode = dockerOk('inspect', '--format', '{{.State.ExitCode}}', id);
  assert.equal(exitCode, '0', `Exit code after SIGTERM. Output:\n${docker('logs', id).output}`);
}

/** The page and everything that it loads. */
async function checkDashboard(url) {
  const page = await fetch(`${url}/ops`);
  assert.equal(page.status, 200, '/ops is not served');
  const files = [...(await page.text()).matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)];
  assert.ok(files.length >= 2, 'The page loads no script or no style');
  for (const [, path] of files) {
    assert.equal((await fetch(url + path)).status, 200, `${path} is not served`);
  }
}

const checks = {
  'does not run as root': () => {
    const { status, output } = runOnce('id', '-u');
    assert.equal(status, 0, output);
    assert.notEqual(output, '0');
  },

  'argon2 loads and works': () => {
    const code = `const argon2 = require('argon2');
      argon2.hash('a').then((hash) => argon2.verify(hash, 'a')).then((ok) => console.log(ok));`;
    assert.equal(runOnce('node', '-e', code).output, 'true');
  },

  'contains no .env file': () => {
    const { status, output } = runOnce(
      'find',
      '/app',
      '-name',
      '.env*',
      '-not',
      '-path',
      '*/node_modules/*',
    );
    assert.equal(status, 0, output);
    assert.equal(output, '');
  },

  'contains no development packages': () => {
    for (const name of ['typescript', 'jest']) {
      const { status, output } = runOnce('node', '-e', `require.resolve('${name}')`);
      assert.notEqual(status, 0, `${name} is in the image`);
      assert.match(output, /MODULE_NOT_FOUND/);
    }
  },

  'refuses the public JWT_SECRET, because NODE_ENV is production': () => {
    const settings = envArgs({ ...SETTINGS, JWT_SECRET: JWT_SECRET_PLACEHOLDER });
    // Stops before it connects to anything, so it needs no network.
    const { status, output } = docker('run', '--rm', ...settings, IMAGE);
    assert.equal(status, 1, output);
    assert.match(output, /JWT_SECRET must not be the public placeholder/);
  },

  'the migration command applies every migration once': () => {
    const { entries } = JSON.parse(readFileSync(JOURNAL, 'utf8'));
    assert.deepEqual(
      migrate(),
      entries.map(({ tag }) => tag),
    );
    assert.deepEqual(migrate(), []);
  },

  'api answers /health/ready, serves the dashboard and stops cleanly': async () => {
    const id = await startRole('api');
    const address = dockerOk('port', id, '3000/tcp').split('\n')[0];
    await waitUntil('/health/ready to return 200', id, async () => {
      const response = await fetch(`http://${address}/health/ready`, {
        signal: AbortSignal.timeout(5_000),
      }).catch(() => null);
      return response?.status === 200;
    });
    await checkDashboard(`http://${address}`);
    assertStopsCleanly(id);
  },

  'worker stays running and stops cleanly': async () => {
    const id = await startRole('worker');
    await sleep(3_000);
    assert.ok(isRunning(id), `The worker stopped:\n${docker('logs', id).output}`);
    assertStopsCleanly(id);
  },
};

let failed = false;
let databaseCreated = false;
try {
  dockerOk('image', 'inspect', '--format', '{{.Id}}', IMAGE);
  dockerOk('compose', 'up', '--detach', '--wait');
  runSql(`CREATE DATABASE ${DATABASE}`);
  databaseCreated = true;
  for (const [name, check] of Object.entries(checks)) {
    try {
      await check();
      console.log(`ok      ${name}`);
    } catch (error) {
      failed = true;
      console.error(`FAILED  ${name}\n${error.message}`);
    }
  }
} catch (error) {
  failed = true;
  console.error(error.message);
} finally {
  if (containers.length > 0) docker('rm', '--force', ...containers);
  // FORCE closes connections that a container left open.
  if (databaseCreated) runSql(`DROP DATABASE ${DATABASE} WITH (FORCE)`);
}
process.exitCode = failed ? 1 : 0;
