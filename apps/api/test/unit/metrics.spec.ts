import { once } from 'node:events';
import { get } from 'node:http';
import { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { Controller, Get, NotFoundException, Param, Sse } from '@nestjs/common';
import { of } from 'rxjs';
import request from 'supertest';
import { Public } from '../../src/common/auth/public.decorator';
import { createTestApp, TestApp } from '../support/test-app';

let slowRequestArrived: () => void;

@Controller('test')
@Public()
class TestController {
  @Get('slow/:id')
  neverAnswers(): Promise<never> {
    slowRequestArrived();
    return new Promise(() => undefined);
  }

  @Sse('stream/:id')
  stream(@Param('id') id: string) {
    if (id === 'missing') throw new NotFoundException();
    return of({ data: 'event' });
  }

  @Get(':id')
  get(): string {
    return 'ok';
  }
}

describe('metrics', () => {
  let testApp: TestApp;

  const start = async (env: NodeJS.ProcessEnv = {}) => {
    testApp = await createTestApp([TestController], env);
    return request(testApp.app.getHttpServer());
  };
  afterEach(() => testApp.app.close());

  /** The lines that count requests, such as ..._count{method="GET",route="/docs",status="200"} 1 */
  const requestCounts = (metrics: string) =>
    metrics.split('\n').filter((line) => line.startsWith('http_request_duration_seconds_count'));

  it('serves process metrics and request durations in the Prometheus format', async () => {
    const http = await start();
    await http.get('/test/1').expect(200);
    const response = await http.get('/metrics').expect(200);

    expect(response.headers['content-type']).toBe('text/plain; charset=utf-8; version=0.0.4');
    expect(response.text).toContain('process_resident_memory_bytes');
    expect(response.text).toContain('nodejs_eventloop_lag_seconds');
    expect(response.text).toContain('# TYPE http_request_duration_seconds histogram');
    expect(response.text).toContain('http_request_duration_seconds_bucket{le="0.05"');
  });

  it('counts requests by route template, not by URL', async () => {
    const http = await start();
    await http.get('/test/first-id').expect(200);
    await http.get('/test/second-id?query=third-id').expect(200);
    const { text } = await http.get('/metrics').expect(200);

    expect(requestCounts(text)).toEqual([
      'http_request_duration_seconds_count{method="GET",route="/test/:id",status="200"} 2',
    ]);
    expect(text).not.toMatch(/first-id|second-id|third-id/);
  });

  it('counts requests without a route together', async () => {
    const http = await start();
    await http.get('/unknown/1').expect(404);
    await http.get('/unknown/2').expect(404);
    await http.post('/test/1').type('json').send('{"broken').expect(400);
    const { text } = await http.get('/metrics').expect(200);

    expect(requestCounts(text)).toEqual([
      'http_request_duration_seconds_count{method="GET",route="unmatched",status="404"} 2',
      'http_request_duration_seconds_count{method="POST",route="unmatched",status="400"} 1',
    ]);
  });

  it('leaves out streams, but not a refused one', async () => {
    const http = await start();
    await http.get('/test/stream/1').expect(200).expect('Content-Type', 'text/event-stream');
    await http.get('/test/stream/missing').expect(404);
    const { text } = await http.get('/metrics').expect(200);

    expect(requestCounts(text)).toEqual([
      'http_request_duration_seconds_count{method="GET",route="/test/stream/:id",status="404"} 1',
    ]);
  });

  it('counts a request whose client gives up', async () => {
    const http = await start();
    const server = testApp.app.getHttpServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;

    const arrived = new Promise<void>((resolve) => (slowRequestArrived = resolve));
    const sent = get({ host: '127.0.0.1', port, path: '/test/slow/1' });
    sent.on('error', () => undefined);
    await arrived;
    sent.destroy();
    // The server needs a moment to notice that the client is gone.
    await sleep(200);
    const { text } = await http.get('/metrics').expect(200);

    expect(requestCounts(text)).toEqual([
      'http_request_duration_seconds_count{method="GET",route="/test/slow/:id",status="aborted"} 1',
    ]);
  });

  it('keeps the numbers of two apps in one process apart', async () => {
    const http = await start();
    const other = await createTestApp([TestController]);
    await request(other.app.getHttpServer()).get('/test/1').expect(200);
    await other.app.close();
    const { text } = await http.get('/metrics').expect(200);

    expect(requestCounts(text)).toEqual([]);
  });

  describe('with METRICS_TOKEN', () => {
    const TOKEN = 'metrics-token';

    it('accepts the right token', async () => {
      const http = await start({ METRICS_TOKEN: TOKEN });

      await http.get('/metrics').set('Authorization', `Bearer ${TOKEN}`).expect(200);
    });

    it.each([
      { problem: 'no token', path: '/metrics', header: undefined },
      { problem: 'a wrong token', path: '/metrics', header: 'Bearer wrong' },
      { problem: 'another scheme', path: '/metrics', header: `Basic ${TOKEN}` },
      { problem: 'a token in the URL', path: `/metrics?token=${TOKEN}`, header: undefined },
    ])('refuses $problem', async ({ path, header }) => {
      const http = await start({ METRICS_TOKEN: TOKEN });
      const response = await http.get(path).set(header ? { Authorization: header } : {});

      expect(response.status).toBe(401);
      expect(response.body).toMatchObject({ error: { code: 'UNAUTHENTICATED' } });
      expect(response.text).not.toContain('process_resident_memory_bytes');
    });
  });
});
