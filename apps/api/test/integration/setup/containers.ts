import { AddressInfo, createServer } from 'node:net';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

// The same images as in docker-compose.yml. A fixed port on this computer is only needed by tests
// that replace a container while the app is running.

/** A port that is free now. A replaced container must come back on the port the app knows. */
export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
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
    .withCommand(['redis-server', '--maxmemory-policy', 'noeviction'])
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
