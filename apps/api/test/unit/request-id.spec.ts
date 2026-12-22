import request from 'supertest';
import { createTestApp, TestApp } from '../support/test-app';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('X-Request-Id', () => {
  let testApp: TestApp;

  beforeAll(async () => {
    testApp = await createTestApp();
  });
  afterAll(() => testApp.app.close());

  async function responseId(sent?: string): Promise<string | undefined> {
    const call = request(testApp.app.getHttpServer()).get('/any');
    if (sent !== undefined) call.set('X-Request-Id', sent);
    return (await call).headers['x-request-id'];
  }

  it('is a new UUID for each request when the client sends none', async () => {
    const first = await responseId();
    const second = await responseId();

    expect(first).toMatch(UUID);
    expect(second).toMatch(UUID);
    expect(first).not.toBe(second);
  });

  it.each(['order-42_test.1', 'a'.repeat(128)])('reuses the safe value "%s"', async (sent) => {
    expect(await responseId(sent)).toBe(sent);
  });

  it.each(['', 'a'.repeat(129), 'two words', '<script>', '{"level":"error"}'])(
    'replaces the unsafe value "%s"',
    async (sent) => {
      expect(await responseId(sent)).toMatch(UUID);
    },
  );
});
