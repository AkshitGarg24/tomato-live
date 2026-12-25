import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createTestApp, TestApp } from '../support/test-app';

// Every endpoint that answers without a token. A new entry is a decision, not a fix for this test.
const PUBLIC_ROUTES = [
  'GET /health/live',
  'GET /health/ready',
  // Protected by METRICS_TOKEN, if that is set.
  'GET /metrics',
  'POST /api/auth/login',
  'POST /api/auth/register',
  'POST /api/eval/actors',
];

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

interface Route {
  method: Method;
  path: string;
  /** Whether the documentation shows that the route needs a token. */
  hasPadlock: boolean;
}

// A route that is hidden from the documentation would not be tested here, so none may be hidden.
describe('routes in the API documentation', () => {
  let testApp: TestApp;
  let routes: Route[];

  beforeAll(async () => {
    testApp = await createTestApp();
    const response = await http().get('/docs-json').expect(200);
    const { paths } = response.body as {
      paths: Record<string, Record<Method, { security?: object[] }>>;
    };
    routes = Object.entries(paths).flatMap(([path, operations]) =>
      Object.entries(operations).map(([method, { security }]) => ({
        method: method as Method,
        path,
        hasPadlock: Boolean(security?.length),
      })),
    );
  });
  afterAll(() => testApp.app.close());

  const http = () => request(testApp.app.getHttpServer());
  const namesOf = (list: Route[]) =>
    list.map(({ method, path }) => `${method.toUpperCase()} ${path}`).sort();

  // The token is checked before the input and before any store is used, so an open route is
  // recognised by any other answer, such as 400 for the missing body.
  it('need a token, except the public ones', async () => {
    const open: Route[] = [];
    for (const route of routes) {
      const { status } = await http()[route.method](route.path.replace(/{\w+}/g, randomUUID()));
      if (status !== 401) open.push(route);
    }

    expect(routes.length).toBeGreaterThan(PUBLIC_ROUTES.length);
    expect(namesOf(open)).toEqual(PUBLIC_ROUTES);
  });

  it('show a padlock exactly when they need a token', () => {
    expect(namesOf(routes.filter(({ hasPadlock }) => !hasPadlock))).toEqual(PUBLIC_ROUTES);
  });
});
