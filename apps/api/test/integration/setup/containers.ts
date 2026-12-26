import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

// The same images as in docker-compose.yml. A fixed port on this computer is only needed by tests
// that replace a container while the app is running.

// Below the ports that macOS, Linux and Windows give to other programs and to containers.
const FIRST_PORT = 20_000;
const LAST_PORT = 32_000;

/** A port that is free now. A replaced container must come back on the port the app knows. */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = randomInt(FIRST_PORT, LAST_PORT);
    // macOS lets two programs share a port if only one of them names an address. Requests to
    // 127.0.0.1 then reach the other program, so both ways of listening must be free.
    if ((await canListen(port)) && (await canListen(port, '127.0.0.1'))) return port;
  }
}

async function canListen(port: number, host?: string): Promise<boolean> {
  const server = createServer();
  try {
    server.listen(port, host);
    await once(server, 'listening');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') return false;
    throw error;
  }
  server.close();
  await once(server, 'close');
  return true;
}

export function startPostgres(hostPort?: number): Promise<StartedTestContainer> {
  return (
    new GenericContainer('postgres:16-bookworm')
      .withEnvironment({
        POSTGRES_USER: 'tomato',
        POSTGRES_PASSWORD: 'tomato',
        POSTGRES_DB: 'tomato',
      })
      .withExposedPorts(hostPort ? { container: 5432, host: hostPort } : 5432)
      // The message appears twice: first from a temporary server that only prepares the database.
      .withWaitStrategy(
        Wait.forAll([
          Wait.forListeningPorts(),
          Wait.forLogMessage(/database system is ready to accept connections/, 2),
        ]),
      )
      .start()
  );
}

export function startRedis(hostPort?: number): Promise<StartedTestContainer> {
  return new GenericContainer('redis:7-bookworm')
    .withCommand(['redis-server', '--maxmemory-policy', 'noeviction', '--databases', '32'])
    .withExposedPorts(hostPort ? { container: 6379, host: hostPort } : 6379)
    .withWaitStrategy(
      Wait.forAll([Wait.forListeningPorts(), Wait.forLogMessage(/Ready to accept connections/)]),
    )
    .start();
}

export function postgresUrl(container: StartedTestContainer): string {
  return `postgres://tomato:tomato@${container.getHost()}:${container.getMappedPort(5432)}/tomato`;
}

export function redisUrl(container: StartedTestContainer): string {
  return `redis://${container.getHost()}:${container.getMappedPort(6379)}`;
}
