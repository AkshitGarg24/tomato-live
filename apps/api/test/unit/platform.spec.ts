import { Controller, Get } from '@nestjs/common';
import request from 'supertest';
import { Public } from '../../src/common/auth/public.decorator';
import { createTestApp, TestApp } from '../support/test-app';

@Controller('test')
@Public()
class TestController {
  @Get()
  get(): string {
    return 'ok';
  }
}

const ALLOWED = 'https://allowed.example';
const REFUSED = 'https://refused.example';

describe('platform', () => {
  let testApp: TestApp;

  beforeAll(async () => {
    testApp = await createTestApp([TestController], { CORS_ORIGINS: ALLOWED });
  });
  afterAll(() => testApp.app.close());

  const http = () => request(testApp.app.getHttpServer());

  describe('documentation', () => {
    it('serves the page and its script', async () => {
      const page = await http().get('/docs').expect(200);
      await http().get('/docs/swagger-ui-init.js').expect(200);
      await http().get('/docs/swagger-ui-bundle.js').expect(200);

      expect(page.text).toContain('swagger-ui');
    });

    it('describes the error format for every endpoint', async () => {
      const response = await http().get('/docs-json').expect(200);

      expect(response.body).toMatchObject({
        paths: {
          '/test': {
            get: {
              responses: {
                default: {
                  content: {
                    'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
                  },
                },
              },
            },
          },
        },
        components: {
          schemas: {
            ErrorResponse: { properties: { error: { $ref: '#/components/schemas/ErrorBody' } } },
            ErrorBody: { required: ['code', 'message', 'details', 'request_id', 'timestamp'] },
          },
        },
      });
    });
  });

  it.each([
    {
      path: '/health/ready',
      status: '503',
      code: 'SERVICE_UNAVAILABLE',
      details: { checks: { postgres: 'up', redis: 'down' } },
    },
    { path: '/metrics', status: '401', code: 'UNAUTHENTICATED', details: {} },
  ])('documents that $path can return $status', async ({ path, status, code, details }) => {
    const response = await http().get('/docs-json').expect(200);
    const { paths } = response.body as {
      paths: Record<string, { get: { responses: Record<string, unknown> } }>;
    };

    expect(paths[path]?.get.responses[status]).toEqual({
      description: expect.stringContaining(code) as string,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorResponse' },
          example: { error: expect.objectContaining({ code, details }) as object },
        },
      },
    });
  });

  it.each(['/test', '/docs', '/unknown'])('sends security headers for %s', async (path) => {
    const { headers } = await http().get(path);

    expect(headers).toMatchObject({
      'content-security-policy': expect.stringContaining("default-src 'self'") as string,
      'strict-transport-security': expect.stringContaining('max-age=') as string,
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'SAMEORIGIN',
    });
    expect(headers).not.toHaveProperty('x-powered-by');
  });

  describe('CORS', () => {
    it('lets an allowed site read the response and our own headers', async () => {
      const { headers } = await http().get('/test').set('Origin', ALLOWED).expect(200);

      expect(headers['access-control-allow-origin']).toBe(ALLOWED);
      expect(headers['access-control-expose-headers']).toBe(
        'X-Request-Id,Idempotent-Replayed,RateLimit-Limit,RateLimit-Remaining,RateLimit-Reset,Retry-After',
      );
    });

    it('answers the preflight request of an allowed site', async () => {
      const { headers } = await http()
        .options('/test')
        .set('Origin', ALLOWED)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'authorization,idempotency-key')
        .expect(204);

      expect(headers['access-control-allow-origin']).toBe(ALLOWED);
      expect(headers['access-control-allow-headers']).toBe('authorization,idempotency-key');
    });

    it('gives any other site no permission', async () => {
      const get = await http().get('/test').set('Origin', REFUSED);
      const preflight = await http().options('/test').set('Origin', REFUSED);

      expect(get.headers).not.toHaveProperty('access-control-allow-origin');
      expect(preflight.headers).not.toHaveProperty('access-control-allow-origin');
    });

    it('gives no site permission when the list is empty', async () => {
      const { app } = await createTestApp([TestController]);
      const { headers } = await request(app.getHttpServer()).get('/test').set('Origin', ALLOWED);
      await app.close();

      expect(headers).not.toHaveProperty('access-control-allow-origin');
    });
  });
});
