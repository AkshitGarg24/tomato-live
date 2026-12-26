import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { userRole } from '../../src/database/schema/actors';
import { TokenService } from '../../src/modules/auth/token.service';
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
  // Protected by its signature.
  'POST /api/payments/webhook',
];

// Routes that refuse a role only for some bodies, each with a body that some roles may not send.
const REFUSED_BODIES: Record<string, object> = {
  'POST /api/orders/{id}/status': { status: 'READY' },
};

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

interface Operation {
  security?: object[];
  parameters?: object[];
  requestBody?: object;
  responses: Record<string, unknown>;
}

interface Route {
  method: Method;
  path: string;
  /** Whether the documentation shows that the route needs a token. */
  hasPadlock: boolean;
  hasInput: boolean;
  /** The status codes in the documentation. */
  statuses: string[];
}

// A route that is hidden from the documentation would not be tested here, so none may be hidden.
describe('routes in the API documentation', () => {
  let testApp: TestApp;
  let routes: Route[];

  beforeAll(async () => {
    testApp = await createTestApp();
    const response = await http().get('/docs-json').expect(200);
    const { paths } = response.body as {
      paths: Record<string, Record<Method, Operation>>;
    };
    routes = Object.entries(paths).flatMap(([path, operations]) =>
      Object.entries(operations).map(([method, operation]) => ({
        method: method as Method,
        path,
        hasPadlock: Boolean(operation.security?.length),
        hasInput: Boolean(operation.parameters?.length || operation.requestBody),
        statuses: Object.keys(operation.responses),
      })),
    );
  });
  afterAll(() => testApp.app.close());

  const http = () => request(testApp.app.getHttpServer());
  async function statusOf({ method, path }: Route, token?: string, body?: object): Promise<number> {
    const response = await http()
      [method](path.replace(/{\w+}/g, randomUUID()))
      .set(token ? { Authorization: `Bearer ${token}` } : {})
      .send(body);
    return response.status;
  }
  const documenting = (status: string) =>
    namesOf(routes.filter(({ statuses }) => statuses.includes(status)));
  const nameOf = ({ method, path }: Route) => `${method.toUpperCase()} ${path}`;
  const namesOf = (list: Route[]) => list.map(nameOf).sort();

  // The token is checked before the input and before any store is used, so an open route is
  // recognised by any other answer, such as 400 for the missing body.
  it('need a token, except the public ones', async () => {
    const open: Route[] = [];
    for (const route of routes) {
      if ((await statusOf(route)) !== 401) open.push(route);
    }

    expect(routes.length).toBeGreaterThan(PUBLIC_ROUTES.length);
    expect(namesOf(open)).toEqual(PUBLIC_ROUTES);
  });

  it('show a padlock exactly when they need a token', () => {
    expect(namesOf(routes.filter(({ hasPadlock }) => !hasPadlock))).toEqual(PUBLIC_ROUTES);
  });

  it('document the 401 of a missing token', () => {
    const closed = namesOf(routes.filter(({ hasPadlock }) => hasPadlock));

    expect(documenting('401')).toEqual(expect.arrayContaining(closed));
  });

  it('document the 400 exactly when they have input', () => {
    expect(documenting('400')).toEqual(namesOf(routes.filter(({ hasInput }) => hasInput)));
  });

  // The role is checked before the input, except for REFUSED_BODIES, and before any store is used. An allowed role gets another
  // error here, because the stores are fake.
  it('document the 403 exactly when they refuse a role', async () => {
    const tokens = userRole.enumValues.map(
      (role) => testApp.app.get(TokenService).issue({ id: 'x', role, restaurantId: null }).token,
    );
    const refusing: Route[] = [];
    for (const route of routes.filter(({ hasPadlock }) => hasPadlock)) {
      const statuses = await Promise.all(
        tokens.map((token) => statusOf(route, token, REFUSED_BODIES[nameOf(route)])),
      );
      if (statuses.includes(403)) refusing.push(route);
    }

    expect(refusing).not.toEqual([]);
    expect(documenting('403')).toEqual(namesOf(refusing));
  });
});
