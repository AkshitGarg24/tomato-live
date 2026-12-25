import { Controller, Get, Logger } from '@nestjs/common';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import request from 'supertest';
import { Public } from '../../src/common/auth/public.decorator';
import { createLogger } from '../../src/common/logger/logger';
import { createTestApp, TestApp } from '../support/test-app';

const failedQuery = () =>
  new DrizzleQueryError(
    'insert into "users" ("email", "password_hash") values ($1, $2)',
    ['hidden@example.com', 'hidden-hash'],
    new Error('connection lost'),
  );

@Controller('test')
@Public()
class TestController {
  private readonly logger = new Logger('TestController');

  @Get('ok')
  ok(): string {
    this.logger.log('inside the handler');
    return 'ok';
  }

  @Get('crash')
  crash(): void {
    throw new Error('database exploded');
  }

  @Get('failed-query')
  failQuery(): void {
    throw failedQuery();
  }

  @Get('handled-failed-query')
  handleFailedQuery(): void {
    this.logger.error({ err: failedQuery() });
  }
}

describe('request logs', () => {
  let testApp: TestApp;

  beforeAll(async () => {
    testApp = await createTestApp([TestController]);
  });
  afterAll(() => testApp.app.close());
  beforeEach(() => {
    testApp.logLines.length = 0;
  });

  const http = () => request(testApp.app.getHttpServer());
  const logs = () => testApp.logLines.map((line) => JSON.parse(line) as Record<string, unknown>);

  it('writes one line per request, with exactly these fields', async () => {
    await http().get('/unknown').set('X-Request-Id', 'req-1');

    expect(logs()).toEqual([
      {
        level: 'info',
        time: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/) as string,
        request_id: 'req-1',
        method: 'GET',
        path: '/unknown',
        status: 404,
        duration_ms: expect.any(Number) as number,
        message: 'request completed',
      },
    ]);
  });

  it('adds the request id to lines written by a handler', async () => {
    await http().get('/test/ok').set('X-Request-Id', 'req-2');

    expect(logs()).toEqual([
      expect.objectContaining({ message: 'inside the handler', request_id: 'req-2' }),
      expect.objectContaining({ message: 'request completed', request_id: 'req-2', status: 200 }),
    ]);
  });

  it('logs a request whose body is not valid JSON', async () => {
    await http()
      .post('/test/ok')
      .set('X-Request-Id', 'req-3')
      .type('json')
      .send('{"password":"hidden-password"');

    expect(logs()).toEqual([expect.objectContaining({ request_id: 'req-3', status: 400 })]);
    expect(testApp.logLines.join()).not.toContain('hidden-password');
  });

  it('logs a crash as an error with its stack', async () => {
    await http().get('/test/crash').set('X-Request-Id', 'req-4');

    expect(logs()).toEqual([
      expect.objectContaining({
        level: 'error',
        request_id: 'req-4',
        status: 500,
        err: expect.objectContaining({
          message: 'database exploded',
          stack: expect.stringContaining('logger.spec.ts') as string,
        }) as object,
      }),
    ]);
  });

  it.each(['/test/failed-query', '/test/handled-failed-query'])(
    'logs why a query failed, but not its values (%s)',
    async (path) => {
      await http().get(path);

      const [line] = logs();
      expect(line).toMatchObject({
        level: 'error',
        err: {
          message:
            'Failed query: insert into "users" ("email", "password_hash") values ($1, $2): connection lost',
          stack: expect.stringContaining('logger.spec.ts') as string,
        },
      });
      expect(testApp.logLines.join()).not.toContain('hidden');
    },
  );

  it.each(['/test/ok', '/test/crash', '/unknown'])(
    'never logs a token sent to %s in the header or the URL',
    async (path) => {
      await http()
        .get(`${path}?access_token=hidden-url-token&access%5Ftoken=hidden-encoded-token`)
        .set('Authorization', 'Bearer hidden-header-token');

      expect(logs().at(-1)).toMatchObject({ path });
      expect(testApp.logLines.join()).not.toContain('hidden');
    },
  );
});

describe('createLogger', () => {
  it('hides the values of a failed query that is logged directly', () => {
    const lines: string[] = [];
    createLogger({ write: (line) => void lines.push(line) }).error(failedQuery());

    expect(lines.join()).toContain('connection lost');
    expect(lines.join()).not.toContain('hidden');
  });

  it('hides the values of a failed query inside other errors, and keeps their details', () => {
    const lines: string[] = [];
    const logger = createLogger({ write: (line) => void lines.push(line) });
    const inner = new Error('could not save', { cause: failedQuery() });
    const outer = Object.assign(new Error('job failed', { cause: inner }), { job_id: 'job-1' });

    logger.error(outer);
    logger.error({ err: outer }, 'with a text');

    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(JSON.parse(line)).toMatchObject({
        err: {
          message: expect.stringMatching(
            /^job failed: could not save: Failed query: .*: connection lost$/,
          ) as string,
          stack: expect.stringContaining('logger.spec.ts') as string,
          job_id: 'job-1',
        },
      });
      expect(line).not.toContain('hidden');
    }
    expect(outer.cause).toBe(inner);
  });

  it('logs errors whose causes form a circle', () => {
    const lines: string[] = [];
    const error = new Error('first');
    error.cause = new Error('second', { cause: error });
    createLogger({ write: (line) => void lines.push(line) }).error(error);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('first: second');
  });

  it('masks tokens and passwords in objects that are logged by mistake', () => {
    const lines: string[] = [];
    const logger = createLogger({ write: (line) => void lines.push(line) });

    logger.info({ authorization: 'hidden', access_token: 'hidden' });
    logger.info({ token: 'hidden', password: 'hidden' });
    logger.info({ passwordHash: 'hidden', password_hash: 'hidden' });
    logger.info({ headers: { authorization: 'hidden' } });
    logger.info({ req: { headers: { authorization: 'hidden' } } });

    expect(lines).toHaveLength(5);
    expect(lines.join()).not.toContain('hidden');
  });
});
