import { once } from 'node:events';
import { AddressInfo, connect, createServer, Server, Socket } from 'node:net';
import type { Redis } from 'ioredis';

/** Stands between the app and Redis, so that a test decides when a request arrives. */
export class RedisProxy {
  private readonly server: Server;
  private readonly sockets = new Set<Socket>();
  private onHeld?: () => void;

  constructor(private readonly url: URL) {
    this.server = createServer((client) => {
      const upstream = connect(Number(url.port), url.hostname);
      for (const [from, to] of [
        [client, upstream],
        [upstream, client],
      ] as const) {
        this.sockets.add(from);
        from.on('error', () => undefined);
        from.on('close', () => {
          this.sockets.delete(from);
          to.destroy();
        });
      }
      client.on('data', (data) => (this.onHeld ? this.onHeld() : upstream.write(data)));
      upstream.on('data', (data) => client.write(data));
    });
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  /** Returns the URL of Redis through this proxy. The port is only needed to start again. */
  async listen(port = 0): Promise<string> {
    this.server.listen(port, '127.0.0.1');
    await once(this.server, 'listening');
    const proxied = new URL(this.url);
    proxied.hostname = '127.0.0.1';
    proxied.port = String(this.port);
    return proxied.toString();
  }

  /** From now on nothing reaches Redis. Resolves when the first request was held back. */
  hold(): Promise<void> {
    return new Promise((resolve) => (this.onHeld = resolve));
  }

  /** Cuts all connections. New ones work again. */
  cut(): void {
    this.onHeld = undefined;
    for (const socket of this.sockets) socket.destroy();
  }

  /** Cuts all connections. New ones are refused. */
  close(): void {
    this.server.close();
    this.cut();
  }
}

/** Runs the work while Redis is not connected. Returns how long it took. */
export async function timeWhileDisconnected(
  redis: Redis,
  work: () => Promise<unknown>,
): Promise<number> {
  redis.disconnect();
  const startedAt = performance.now();
  try {
    await work();
    return performance.now() - startedAt;
  } finally {
    await redis.connect();
  }
}

/** Runs the work while Redis, behind this proxy, does not answer. Returns how long it took. */
export async function timeWhileSilent(
  proxy: RedisProxy,
  redis: Redis,
  work: () => Promise<unknown>,
): Promise<number> {
  const held = proxy.hold();
  const startedAt = performance.now();
  try {
    await work();
    const duration = performance.now() - startedAt;
    await held;
    return duration;
  } finally {
    const isBack = once(redis, 'ready');
    proxy.cut();
    await isBack;
  }
}
