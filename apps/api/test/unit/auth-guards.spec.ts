import { Body, Controller, Get, Post } from '@nestjs/common';
import { JwtService, JwtSignOptions } from '@nestjs/jwt';
import { IsInt } from 'class-validator';
import request from 'supertest';
import type { AuthUser, Role } from '../../src/common/auth/auth-user';
import { Public } from '../../src/common/auth/public.decorator';
import { CurrentUser } from '../../src/modules/auth/current-user.decorator';
import { Roles } from '../../src/modules/auth/roles.decorator';
import { TokenService } from '../../src/modules/auth/token.service';
import { createTestApp, TestApp } from '../support/test-app';

class NumberDto {
  @IsInt()
  number!: number;
}

@Controller('test')
class TestController {
  @Get('any-role')
  anyRole(@CurrentUser() user: AuthUser): AuthUser {
    return user;
  }

  @Post('riders-and-admins')
  @Roles('rider', 'admin')
  ridersAndAdmins(@Body() body: NumberDto): NumberDto {
    return body;
  }

  @Get('public')
  @Public()
  open(): string {
    return 'ok';
  }
}

@Controller('admin-test')
@Roles('admin')
class AdminController {
  @Get()
  get(): string {
    return 'ok';
  }
}

const SECRET = 's'.repeat(32);
const METRICS_TOKEN = 'metrics-token';
const RIDER: AuthUser = { id: 'rider-id', role: 'rider', restaurantId: null };

/** Signs a token without the app, so that each part of it can be wrong. */
const sign = (options: JwtSignOptions = {}) =>
  new JwtService().sign(
    { sub: RIDER.id, role: RIDER.role },
    { secret: SECRET, expiresIn: 60, ...options },
  );

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

function withChangedRole(token: string): string {
  const [header, payload, signature] = token.split('.');
  const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString()) as object;
  return [header, encode({ ...claims, role: 'admin' }), signature].join('.');
}

const unsigned = () =>
  `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: 'x', role: 'admin', exp: 9_999_999_999 })}.`;

describe('guards', () => {
  let testApp: TestApp;

  beforeAll(async () => {
    testApp = await createTestApp([TestController, AdminController], {
      JWT_SECRET: SECRET,
      METRICS_TOKEN,
    });
  });
  afterAll(() => testApp.app.close());
  beforeEach(() => {
    testApp.logLines.length = 0;
  });

  const http = () => request(testApp.app.getHttpServer());
  const tokenOf = (user: AuthUser) => testApp.app.get(TokenService).issue(user).token;
  const bearerOf = (role: Role) => `Bearer ${tokenOf({ id: 'user-id', role, restaurantId: null })}`;
  const lastLog = () => JSON.parse(testApp.logLines.at(-1)!) as Record<string, unknown>;

  describe('token', () => {
    it.each([
      { problem: 'no header', header: undefined },
      { problem: 'an empty token', header: 'Bearer ' },
      { problem: 'another scheme', header: `Basic ${sign()}` },
      { problem: 'text that is not a token', header: 'Bearer not-a-token' },
      { problem: 'an expired token', header: `Bearer ${sign({ expiresIn: -1 })}` },
      { problem: 'another secret', header: `Bearer ${sign({ secret: 'x'.repeat(32) })}` },
      { problem: 'another algorithm', header: `Bearer ${sign({ algorithm: 'HS512' })}` },
      { problem: 'no signature (alg: none)', header: `Bearer ${unsigned()}` },
      { problem: 'a role changed after signing', header: `Bearer ${withChangedRole(sign())}` },
    ])('is refused with 401: $problem', async ({ header }) => {
      const response = await http()
        .get('/test/any-role')
        .set(header ? { Authorization: header } : {});

      expect(response.status).toBe(401);
      expect(response.body).toMatchObject({
        error: { code: 'UNAUTHENTICATED', message: 'A valid access token is required.' },
      });
    });

    it('is not accepted in the URL', async () => {
      await http().get(`/test/any-role?access_token=${sign()}&token=${sign()}`).expect(401);
    });

    // Proves that the refused tokens above differ from a good one only in the named problem.
    it('is accepted when nothing is wrong', async () => {
      const response = await http()
        .get('/test/any-role')
        .set('Authorization', `Bearer ${sign()}`)
        .expect(200);

      expect(response.body).toEqual(RIDER);
    });

    it('carries the restaurant of its owner', async () => {
      const owner: AuthUser = { id: 'owner-id', role: 'restaurant', restaurantId: 'restaurant-id' };
      const response = await http()
        .get('/test/any-role')
        .set('Authorization', `Bearer ${tokenOf(owner)}`)
        .expect(200);

      expect(response.body).toEqual(owner);
    });

    it('has exactly the agreed claims and lasts 24 hours', () => {
      const { token, expiresIn } = testApp.app.get(TokenService).issue(RIDER);
      const claims = new JwtService().decode<{ iat: number; exp: number }>(token);

      expect(claims).toEqual({
        sub: 'rider-id',
        role: 'rider',
        iat: expect.any(Number) as number,
        exp: claims.iat + 86_400,
      });
      expect(expiresIn).toBe(86_400);
    });
  });

  describe('roles', () => {
    it.each(['customer', 'restaurant', 'rider', 'admin'] as const)(
      'lets a %s call an endpoint without @Roles()',
      async (role) => {
        await http().get('/test/any-role').set('Authorization', bearerOf(role)).expect(200);
      },
    );

    it.each([
      { role: 'rider', status: 201 },
      { role: 'admin', status: 201 },
      { role: 'customer', status: 403 },
      { role: 'restaurant', status: 403 },
    ] as const)('answers $status to a $role', async ({ role, status }) => {
      const response = await http()
        .post('/test/riders-and-admins')
        .set('Authorization', bearerOf(role))
        .send({ number: 1 });

      expect(response.status).toBe(status);
      if (status === 403) expect(response.body).toMatchObject({ error: { code: 'FORBIDDEN' } });
    });

    it('can be set for a whole controller', async () => {
      await http().get('/admin-test').set('Authorization', bearerOf('admin')).expect(200);
      await http().get('/admin-test').set('Authorization', bearerOf('rider')).expect(403);
    });
  });

  it('checks the token first, then the role, then the input', async () => {
    const send = (authorization?: string) =>
      http()
        .post('/test/riders-and-admins')
        .set(authorization ? { Authorization: authorization } : {})
        .send({ number: 'invalid' });

    expect((await send()).status).toBe(401);
    expect((await send(bearerOf('customer'))).status).toBe(403);
    expect((await send(bearerOf('rider'))).status).toBe(400);
  });

  describe('without a token', () => {
    it.each(['/test/public', '/health/live', '/health/ready', '/docs', '/docs-json'])(
      '%s is open',
      async (path) => {
        await http().get(path).expect(200);
      },
    );

    it('an unknown URL is still 404', async () => {
      const response = await http().get('/api/unknown').expect(404);

      expect(response.body).toMatchObject({ error: { code: 'ROUTE_NOT_FOUND' } });
    });

    it('/metrics accepts only its own token', async () => {
      await http().get('/metrics').expect(401);
      await http().get('/metrics').set('Authorization', bearerOf('admin')).expect(401);
      await http().get('/metrics').set('Authorization', `Bearer ${METRICS_TOKEN}`).expect(200);
    });
  });

  describe('log line of a request', () => {
    it.each([
      { path: '/test/any-role', status: 200 },
      { path: '/admin-test', status: 403 },
    ])('names the user for status $status, but never the token', async ({ path, status }) => {
      const token = tokenOf(RIDER);
      await http().get(path).set('Authorization', `Bearer ${token}`).expect(status);

      expect(lastLog()).toMatchObject({ status, user_id: 'rider-id', role: 'rider' });
      expect(testApp.logLines.join()).not.toContain(token);
    });

    it('names no user when the token was refused', async () => {
      const token = sign({ expiresIn: -1 });
      await http().get('/test/any-role').set('Authorization', `Bearer ${token}`).expect(401);

      expect(lastLog()).toMatchObject({ status: 401 });
      expect(lastLog()).not.toHaveProperty('user_id');
      expect(testApp.logLines.join()).not.toContain(token);
    });
  });
});
