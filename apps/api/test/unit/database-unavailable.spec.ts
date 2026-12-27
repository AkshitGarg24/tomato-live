import { once } from 'node:events';
import { AddressInfo, createServer, Server, Socket } from 'node:net';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { DatabaseError, Pool } from 'pg';
import {
  isDatabaseUnavailable,
  isReadUnavailable,
  NoConnectionError,
} from '../../src/database/unavailable';

const TIMEOUT_MS = 200;

/** The error of the installed pg version, so that an update which changes it is noticed. */
async function connectError(host: string, port: number): Promise<unknown> {
  const pool = new Pool({ host, port, connectionTimeoutMillis: TIMEOUT_MS });
  try {
    return await pool.query('SELECT 1').then(
      () => undefined,
      (error: unknown) => error,
    );
  } finally {
    await pool.end();
  }
}

function postgresError(code: string): DatabaseError {
  const error = new DatabaseError('refused', 7, 'error');
  error.code = code;
  return error;
}

const wrapped = (cause: Error) => new DrizzleQueryError('SELECT 1', [], cause);

describe('isDatabaseUnavailable', () => {
  describe('with a server that accepts connections', () => {
    let server: Server;
    let onConnection: (socket: Socket) => void;
    const sockets: Socket[] = [];

    beforeAll(async () => {
      server = createServer((socket) => {
        sockets.push(socket);
        onConnection(socket);
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    });
    afterAll(() => {
      sockets.forEach((socket) => socket.destroy());
      server.close();
    });
    const errorOfServer = () => connectError('127.0.0.1', (server.address() as AddressInfo).port);

    it('is true when it never answers', async () => {
      onConnection = () => undefined;

      expect(isDatabaseUnavailable(new NoConnectionError(await errorOfServer()))).toBe(true);
    });

    it('is false when it closes the connection, which can also happen during a query', async () => {
      onConnection = (socket) => socket.destroy();
      const error = await errorOfServer();

      expect(error).toHaveProperty('message');
      expect(isDatabaseUnavailable(new NoConnectionError(error))).toBe(false);
    });
  });

  it.each(['localhost', '127.0.0.1'])('is true for a closed port on %s', async (host) => {
    const error = await connectError(host, 1);

    expect(isDatabaseUnavailable(new NoConnectionError(error))).toBe(true);
    expect(isDatabaseUnavailable(wrapped(error as Error))).toBe(true);
  });

  it('is false when another service is not reachable', async () => {
    const error: unknown = await fetch('http://127.0.0.1:1').catch((reason: unknown) => reason);

    expect(error).toMatchObject({ message: 'fetch failed' });
    expect(isDatabaseUnavailable(error)).toBe(false);
    expect(isDatabaseUnavailable((error as Error).cause)).toBe(false);
  });

  it.each(['ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'])('is true for %s', (code) => {
    expect(isDatabaseUnavailable(wrapped(Object.assign(new Error('failed'), { code })))).toBe(true);
  });

  it.each(['55P03', '40P01', '40001', '53300', '57P03'])('is true for Postgres code %s', (code) => {
    expect(isDatabaseUnavailable(wrapped(postgresError(code)))).toBe(true);
  });

  it.each([
    ['a broken constraint', wrapped(postgresError('23505'))],
    ['the time limit of a query', wrapped(postgresError('57014'))],
    ['a Postgres that stops', wrapped(postgresError('57P01'))],
    ['a query without an answer', wrapped(new Error('Query read timeout'))],
    ['a lost connection', wrapped(Object.assign(new Error('read'), { code: 'ECONNRESET' }))],
    ['a bug', new TypeError('x is undefined')],
    ['a text', 'ECONNREFUSED'],
    ['nothing', undefined],
  ])('is false for %s', (_name, error) => {
    expect(isDatabaseUnavailable(error)).toBe(false);
  });
});

describe('isReadUnavailable', () => {
  it.each([
    ['a refused connection', wrapped(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))],
    ['no connection', new NoConnectionError(new Error('Connection terminated unexpectedly'))],
    ['a query without an answer', wrapped(new Error('Query read timeout'))],
    ['a lost connection', wrapped(new Error('Connection terminated unexpectedly'))],
    ['the time limit of a query', wrapped(postgresError('57014'))],
    ['a Postgres that stops', wrapped(postgresError('57P01'))],
    ['a Postgres that crashes', wrapped(postgresError('57P02'))],
    ['too many connections', wrapped(postgresError('53300'))],
  ])('is true for %s', (_name, error) => {
    expect(isReadUnavailable(error)).toBe(true);
  });

  it.each([
    ['a wrong query', wrapped(postgresError('42703'))],
    ['a bug', new TypeError('x is undefined')],
    ['nothing', undefined],
  ])('is false for %s', (_name, error) => {
    expect(isReadUnavailable(error)).toBe(false);
  });
});
