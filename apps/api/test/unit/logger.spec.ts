import { Controller, Get, Logger } from '@nestjs/common';
import request from 'supertest';
import { createLogger } from '../../src/common/logger/logger';
import { createTestApp, TestApp } from '../support/test-app';

@Controller('test')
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
  it('masks tokens in objects that are logged by mistake', () => {
    const lines: string[] = [];
    const logger = createLogger({ write: (line) => void lines.push(line) });

    logger.info({ authorization: 'hidden', access_token: 'hidden' });
    logger.info({ headers: { authorization: 'hidden' } });
    logger.info({ req: { headers: { authorization: 'hidden' } } });

    expect(lines).toHaveLength(3);
    expect(lines.join()).not.toContain('hidden');
  });
});
