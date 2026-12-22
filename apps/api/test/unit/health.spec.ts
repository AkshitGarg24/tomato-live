import request from 'supertest';
import { CHECK_TIMEOUT_MS } from '../../src/health/health.service';
import { fakeStores } from '../support/fake-stores';
import { createTestApp, TestApp } from '../support/test-app';

const works = () => Promise.resolve();
const fails = () => Promise.reject(new Error('secret-host refused the connection'));
const neverAnswers = () => new Promise(() => undefined);

describe('health', () => {
  let testApp: TestApp;

  const start = async (...stores: Parameters<typeof fakeStores>) => {
    testApp = await createTestApp([], {}, fakeStores(...stores));
    return request(testApp.app.getHttpServer());
  };
  afterEach(() => testApp.app.close());

  it('is ready when both stores answer', async () => {
    const http = await start(works, works);
    const response = await http.get('/health/ready').expect(200);

    expect(response.body).toEqual({ status: 'ok', checks: { postgres: 'up', redis: 'up' } });
  });

  it.each([
    { postgres: fails, redis: works, checks: { postgres: 'down', redis: 'up' }, names: 'postgres' },
    { postgres: works, redis: fails, checks: { postgres: 'up', redis: 'down' }, names: 'redis' },
    {
      postgres: fails,
      redis: fails,
      checks: { postgres: 'down', redis: 'down' },
      names: 'postgres, redis',
    },
  ])('answers 503 and names: $names', async ({ postgres, redis, checks, names }) => {
    const http = await start(postgres, redis);
    const response = await http.get('/health/ready').set('X-Request-Id', 'req-1').expect(503);

    expect(response.body).toEqual({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: `Not reachable: ${names}.`,
        details: { checks },
        request_id: 'req-1',
        timestamp: expect.any(String) as string,
      },
    });
  });

  it('writes the reason to the logs, not to the response', async () => {
    const http = await start(works, fails);
    const { text } = await http.get('/health/ready').expect(503);

    expect(text).not.toContain('secret-host');
    expect(testApp.logLines.join()).toContain(
      'Readiness check failed for redis: secret-host refused the connection',
    );
  });

  it('does not wait longer than the limit for stores that never answer', async () => {
    const http = await start(neverAnswers, neverAnswers);
    const startedAt = performance.now();
    await http.get('/health/ready').expect(503);

    // Both checks run at the same time, so the limits do not add up.
    expect(performance.now() - startedAt).toBeLessThan(CHECK_TIMEOUT_MS * 1.5);
  });

  it('is live without asking the stores', async () => {
    const postgres = jest.fn(fails);
    const redis = jest.fn(fails);
    const http = await start(postgres, redis);
    const response = await http.get('/health/live').expect(200);

    expect(response.body).toEqual({ status: 'ok' });
    expect(postgres).not.toHaveBeenCalled();
    expect(redis).not.toHaveBeenCalled();
  });
});
