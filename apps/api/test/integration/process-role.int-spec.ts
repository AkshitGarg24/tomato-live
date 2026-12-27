import { ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { Agent, IncomingMessage, request } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { freePort, redisUrl, startRedis } from './setup/containers';
import { createTestDatabase } from './setup/test-database';
import { testRedisUrl } from './setup/test-redis';

// npm run test:integration builds this file first.
const MAIN = join(__dirname, '../../dist/main.js');
const WEBHOOK_SECRET = 'whsec_aiopen_r2_test';

type Role = 'api' | 'worker' | 'all';

interface RunningApp {
  child: ChildProcess;
  port: number;
  /** Everything written so far. */
  output: () => string;
  logs: () => Record<string, unknown>[];
  /** Resolves with the exit code, or null if a signal ended the process. */
  exitCode: Promise<number | null>;
}

const running: ChildProcess[] = [];

// With tables, because the sweepers of the worker start at once.
let databaseUrl: string;
beforeAll(async () => {
  databaseUrl = await createTestDatabase();
});

/** Starts the built app and waits for its startup line. */
async function startApp(role: Role, env: NodeJS.ProcessEnv = {}): Promise<RunningApp> {
  const port = await freePort();
  const child = spawn(process.execPath, [MAIN], {
    env: {
      ...process.env,
      // Every setting that matters here, so that a local .env file changes nothing.
      NODE_ENV: 'test',
      PROCESS_ROLE: role,
      PORT: String(port),
      DATABASE_URL: databaseUrl,
      REDIS_URL: testRedisUrl(15),
      JWT_SECRET: 'j'.repeat(32),
      WEBHOOK_SECRET,
      EVAL_HOOKS_ENABLED: 'true',
      ...env,
    },
  });
  running.push(child);

  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const exitCode = once(child, 'close').then(([code]) => code as number | null);

  const app: RunningApp = {
    child,
    port,
    output: () => output,
    logs: () =>
      output
        .split('\n')
        .filter((line) => line.startsWith('{') && line.endsWith('}'))
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    exitCode,
  };
  await waitUntil(() => {
    if (child.exitCode !== null) throw new Error(`The app stopped during its start:\n${output}`);
    return output.includes('Process started');
  });
  return app;
}

async function waitUntil(condition: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = performance.now() + 20_000;
  while (!(await condition())) {
    if (performance.now() > deadline) throw new Error('Waited too long');
    await sleep(20);
  }
}

function acceptsConnections(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

/** Sends only the headers. The server's "continue" answer proves that the request is open. */
async function openRequest(port: number, agent: Agent | false = false) {
  const open = request({
    host: '127.0.0.1',
    port,
    path: '/health/ready',
    agent,
    headers: { Expect: '100-continue', 'Content-Type': 'application/json', 'Content-Length': 2 },
  });
  // A test that lets the app exit ends this connection.
  open.on('error', () => undefined);
  open.flushHeaders();
  await once(open, 'continue');
  return open;
}

afterEach(() => {
  running.splice(0).forEach((child) => child.kill('SIGKILL'));
});

describe.each(['api', 'worker', 'all'] as const)('role %s', (role) => {
  it('logs its settings once, without the secret, and exits with code 0 on SIGTERM', async () => {
    const app = await startApp(role);
    app.child.kill('SIGTERM');

    expect(await app.exitCode).toBe(0);
    expect(app.logs().filter(({ message }) => message === 'Process started')).toEqual([
      {
        level: 'info',
        time: expect.any(String) as string,
        role,
        eval_hooks_enabled: true,
        webhook_secret_sha256: '3842e289',
        message: 'Process started',
      },
    ]);
    expect(app.output()).not.toContain(WEBHOOK_SECRET);
    expect(app.logs().filter(({ level }) => level !== 'info')).toEqual([]);
  });
});

it.each(['api', 'all'] as const)('role %s answers requests', async (role) => {
  const { port } = await startApp(role);
  const response = await fetch(`http://127.0.0.1:${port}/health/ready`);

  expect(response.status).toBe(200);
});

it('role worker opens no port and stays running', async () => {
  const app = await startApp('worker');

  expect(await acceptsConnections(app.port)).toBe(false);
  // Unused Postgres connections close after 10 s. Until then, they alone keep the process running.
  await sleep(11_000);
  expect(app.child.exitCode).toBeNull();
});

describe('shutdown', () => {
  it('exits with code 0 on Ctrl+C', async () => {
    const app = await startApp('api');
    app.child.kill('SIGINT');

    expect(await app.exitCode).toBe(0);
  });

  it('exits with code 0 while Redis is down', async () => {
    const redis = await startRedis();
    const app = await startApp('worker', { REDIS_URL: redisUrl(redis) });
    await redis.stop();
    await waitUntil(() => app.output().includes('Redis connection lost'));
    const startedAt = performance.now();
    app.child.kill('SIGTERM');

    expect(await app.exitCode).toBe(0);
    // Up to 3 s for each of the three worker modules, one after the other.
    expect(performance.now() - startedAt).toBeLessThan(12_000);
  });

  it('finishes an open request before it closes the stores', async () => {
    const app = await startApp('api');
    const open = await openRequest(app.port);
    app.child.kill('SIGTERM');
    await waitUntil(async () => !(await acceptsConnections(app.port)));

    open.end('{}');
    const [response] = (await once(open, 'response')) as [IncomingMessage];

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(await text(response))).toEqual({
      status: 'ok',
      checks: { postgres: 'up', redis: 'up' },
    });
    expect(await app.exitCode).toBe(0);
  });

  it('ends a reusable connection right after its last response', async () => {
    const app = await startApp('api');
    // Node closes idle connections itself, so this one must be in use when the signal arrives.
    const open = await openRequest(app.port, new Agent({ keepAlive: true }));
    app.child.kill('SIGTERM');
    await waitUntil(async () => !(await acceptsConnections(app.port)));

    open.end('{}');
    const [response] = (await once(open, 'response')) as [IncomingMessage];
    await text(response);
    const answeredAt = performance.now();

    expect(response.statusCode).toBe(200);
    expect(response.headers.connection).toBe('close');
    expect(await app.exitCode).toBe(0);
    // Otherwise Node would wait about 5 s for another request.
    expect(performance.now() - answeredAt).toBeLessThan(2_000);
  });

  it('gives up with exit code 1 when a request never finishes', async () => {
    const app = await startApp('api');
    await openRequest(app.port);
    const startedAt = performance.now();
    app.child.kill('SIGTERM');

    expect(await app.exitCode).toBe(1);
    expect(performance.now() - startedAt).toBeGreaterThan(14_000);
    expect(app.logs().at(-1)).toMatchObject({
      level: 'error',
      message: 'Shutdown took longer than 15000 ms, exiting now',
    });
  });
});
