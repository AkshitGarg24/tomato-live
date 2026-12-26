import { randomUUID } from 'node:crypto';
import { Controller, Get } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { PoolClient } from 'pg';
import request from 'supertest';
import { Public } from '../../src/common/auth/public.decorator';
import { AppException } from '../../src/common/errors/app.exception';
import { ErrorResponse } from '../../src/common/errors/error-response.dto';
import { Database, DatabaseOrTransaction } from '../../src/database/connect-database';
import { users } from '../../src/database/schema/actors';
import { inTransaction, ONE_SNAPSHOT } from '../../src/database/transaction';
import { TokenService } from '../../src/modules/auth/token.service';
import { fakeStores } from '../support/fake-stores';
import { createTestApp, TestApp } from '../support/test-app';
import { connectTestDatabase, createUser } from './setup/test-rows';

const POOL_SIZE = 10;

let testApp: TestApp;
let database: Database;
/** What GET /test/run does in its transaction. */
let work: (tx: DatabaseOrTransaction) => Promise<unknown>;

@Controller('test')
@Public()
class TestController {
  @Get('run')
  async run(): Promise<void> {
    await inTransaction(database, (tx) => work(tx));
  }
}

beforeAll(async () => {
  database = await connectTestDatabase();
  testApp = await createTestApp([TestController], {}, { ...fakeStores(), database });
});
// Also closes the database.
afterAll(() => testApp.app.close());

const get = (path: string) => request(testApp.app.getHttpServer()).get(path);
const codeOf = (response: request.Response) => (response.body as ErrorResponse).error.code;

const rename = (tx: DatabaseOrTransaction, id: string, name: string) =>
  tx.update(users).set({ name }).where(eq(users.id, id));

async function nameOf(id: string): Promise<string> {
  const [user] = await database.select().from(users).where(eq(users.id, id));
  return user!.name;
}

/** Lets Postgres itself report the given error code. */
const failWith = (tx: DatabaseOrTransaction, code: string) =>
  tx.execute(sql.raw(`DO $$ BEGIN RAISE EXCEPTION 'test' USING ERRCODE = '${code}'; END $$`));

/** A promise that resolves once this function was called the given number of times. */
function meetingOf(count: number) {
  let arrived = 0;
  let open: () => void;
  const complete = new Promise<void>((resolve) => (open = resolve));
  return () => {
    if (++arrived >= count) open();
    return complete;
  };
}

describe('inTransaction', () => {
  it('returns the result and saves the changes', async () => {
    const { id } = await createUser(database, 'customer');
    const result = await inTransaction(database, async (tx) => {
      await rename(tx, id, 'New');
      return 'done';
    });

    expect(result).toBe('done');
    expect(await nameOf(id)).toBe('New');
  });

  it('sees one moment in all queries of a snapshot, and refuses to write', async () => {
    const { id } = await createUser(database, 'customer');
    const readTwice = inTransaction(
      database,
      async (tx) => {
        const read = () => tx.select({ name: users.name }).from(users).where(eq(users.id, id));
        const before = await read();
        await rename(database, id, 'Changed meanwhile');
        return [before, await read()];
      },
      ONE_SNAPSHOT,
    );

    expect(await readTwice).toEqual([[{ name: 'Test user' }], [{ name: 'Test user' }]]);
    expect(await nameOf(id)).toBe('Changed meanwhile');
    await expect(
      inTransaction(database, (tx) => rename(tx, id, 'Lost'), ONE_SNAPSHOT),
    ).rejects.toMatchObject({ cause: { code: '25006' } });
  });

  it('repeats a transaction after a deadlock', async () => {
    const first = await createUser(database, 'customer');
    const second = await createUser(database, 'customer');
    const bothLockedOne = meetingOf(2);
    let runs = 0;
    const lockInOrder = (name: string, ids: string[]) =>
      inTransaction(database, async (tx) => {
        runs++;
        await rename(tx, ids[0]!, name);
        await bothLockedOne();
        await rename(tx, ids[1]!, name);
      });

    await Promise.all([
      lockInOrder('A', [first.id, second.id]),
      lockInOrder('B', [second.id, first.id]),
    ]);

    expect(runs).toBe(3);
    // The one that was repeated came last and changed both rows.
    expect(await nameOf(first.id)).toBe(await nameOf(second.id));
  });

  it.each([
    { problem: 'deadlock', code: '40P01' },
    { problem: 'serialization error', code: '40001' },
  ])('gives up after 3 repetitions of a $problem, with a 503', async ({ code }) => {
    const { id } = await createUser(database, 'customer');
    let runs = 0;
    work = async (tx) => {
      runs++;
      await rename(tx, id, 'Lost');
      await failWith(tx, code);
    };
    const response = await get('/test/run').expect(503);

    expect(codeOf(response)).toBe('SERVICE_UNAVAILABLE');
    expect(runs).toBe(4);
    expect(await nameOf(id)).toBe('Test user');
  });

  it.each([
    {
      problem: 'an error of our own',
      status: 404,
      fail: () => Promise.reject(new AppException('NOT_FOUND', 'Order not found.')),
    },
    {
      problem: 'another database error',
      status: 500,
      fail: (tx: DatabaseOrTransaction) => tx.execute(sql`SELECT 1 / 0`),
    },
  ])('does not repeat $problem, and saves nothing', async ({ status, fail }) => {
    const { id } = await createUser(database, 'customer');
    let runs = 0;
    work = async (tx) => {
      runs++;
      await rename(tx, id, 'Lost');
      await fail(tx);
    };
    await get('/test/run').expect(status);

    expect(runs).toBe(1);
    expect(await nameOf(id)).toBe('Test user');
  });

  it('answers 503 after 5 seconds when a row stays locked, without a repetition', async () => {
    const { id } = await createUser(database, 'customer');
    const locker = await database.$client.connect();
    await locker.query('BEGIN');
    await locker.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [id]);
    let runs = 0;
    work = (tx) => {
      runs++;
      return rename(tx, id, 'Lost');
    };

    const startedAt = performance.now();
    const response = await get('/test/run');
    const seconds = (performance.now() - startedAt) / 1_000;
    await locker.query('ROLLBACK');
    locker.release();

    expect(response.status).toBe(503);
    expect(codeOf(response)).toBe('SERVICE_UNAVAILABLE');
    expect(runs).toBe(1);
    expect(seconds).toBeGreaterThan(4.5);
    expect(seconds).toBeLessThan(7);
    expect(await nameOf(id)).toBe('Test user');
  });

  it('answers 503 when all connections are in use, also outside a transaction', async () => {
    const { token } = testApp.app
      .get(TokenService)
      .issue({ id: randomUUID(), role: 'customer', restaurantId: null });
    const list = () => get('/api/restaurants').set('Authorization', `Bearer ${token}`);
    work = (tx) => tx.execute(sql`SELECT 1`);
    const inUse = await Promise.all(
      Array.from({ length: POOL_SIZE }, () => database.$client.connect()),
    );

    const responses = await Promise.all([get('/test/run'), list()]);
    inUse.forEach((client) => client.release());

    expect(responses.map(({ status }) => status)).toEqual([503, 503]);
    expect(responses.map(codeOf)).toEqual(['SERVICE_UNAVAILABLE', 'SERVICE_UNAVAILABLE']);
    await get('/test/run').expect(200);
    await list().expect(200);
  });

  it('gives every connection back, also when BEGIN fails', async () => {
    const { $client: pool } = database;
    const cut = (client: PoolClient) => {
      // Not in the type definition, but the only way to lose a connection before its first query.
      (
        client as unknown as { connection: { stream: { destroy(): void } } }
      ).connection.stream.destroy();
    };
    pool.on('acquire', cut);
    const failures: unknown[] = [];
    for (let i = 0; i <= POOL_SIZE; i++) {
      await inTransaction(database, () => Promise.resolve()).catch((error: unknown) =>
        failures.push(error),
      );
    }
    pool.off('acquire', cut);

    expect(failures).toHaveLength(POOL_SIZE + 1);
    expect(await inTransaction(database, () => Promise.resolve('works'))).toBe('works');
  });

  it('answers 500 and keeps running when the connection is lost during the work', async () => {
    const { id } = await createUser(database, 'customer');
    let runs = 0;
    work = async (tx) => {
      runs++;
      await rename(tx, id, 'Lost');
      await tx.execute(sql`SELECT pg_terminate_backend(pg_backend_pid())`);
    };
    const response = await get('/test/run').expect(500);

    expect(codeOf(response)).toBe('INTERNAL_ERROR');
    expect(runs).toBe(1);
    expect(await nameOf(id)).toBe('Test user');
  });
});
