import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { Database } from '../../src/database/connect-database';
import { restaurants, users } from '../../src/database/schema/actors';
import { LoginResponse, RegisterResponse } from '../../src/modules/auth/auth.dto';
import { PasswordService } from '../../src/modules/auth/password.service';
import { fakeStores } from '../support/fake-stores';
import { createTestApp, TestApp } from '../support/test-app';
import { connectTestDatabase, createUser, restaurantOf } from './setup/test-rows';

const PASSWORD = 'correct-password';

let testApp: TestApp;
let database: Database;

beforeAll(async () => {
  database = await connectTestDatabase();
  testApp = await createTestApp([], {}, { ...fakeStores(), database });
});
// Also closes the database.
afterAll(() => testApp.app.close());

const http = () => request(testApp.app.getHttpServer());
const newEmail = () => `${randomUUID()}@example.com`;
const register = (body: object) => http().post('/api/auth/register').send(body);
const login = (body: object) => http().post('/api/auth/login').send(body);
const me = (token: string) => http().get('/api/auth/me').set('Authorization', `Bearer ${token}`);

async function registered(email = newEmail()): Promise<RegisterResponse> {
  const response = await register({ email, password: PASSWORD, name: 'Asha' }).expect(201);
  return response.body as RegisterResponse;
}

describe('register, login and me', () => {
  it('work together and return exactly the agreed fields', async () => {
    const email = newEmail();
    const user = {
      id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      email,
      name: 'Asha',
      role: 'customer',
      restaurant_id: null,
      created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:]+\.\d{3}Z$/) as string,
    };
    const token = expect.stringMatching(/^[\w-]+\.[\w-]+\.[\w-]+$/) as string;

    const created = await register({ email, password: PASSWORD, name: ' Asha ' }).expect(201);
    expect(created.body).toEqual({ user, token });

    const loggedIn = await login({ email, password: PASSWORD }).expect(200);
    expect(loggedIn.body).toEqual({ user, token, expires_in: 86_400 });

    for (const { body } of [created, loggedIn] as { body: RegisterResponse }[]) {
      const response = await me(body.token).expect(200);
      expect(response.body).toEqual({ user: (created.body as RegisterResponse).user });
    }
  });

  it('never put a password or its hash into a response or a log line', async () => {
    const email = newEmail();
    const { token } = await registered(email);
    const responses = [
      await register({ email, password: PASSWORD, name: 'Asha' }),
      await login({ email, password: PASSWORD }),
      await login({ email, password: 'wrong-password' }),
      await me(token),
    ];
    const visible = [...responses.map(({ text }) => text), ...testApp.logLines].join();

    expect(visible).not.toMatch(/argon2|correct-password|wrong-password/);
    expect(testApp.logLines.join()).not.toContain(token);
  });
});

describe('POST /api/auth/register', () => {
  it('stores the email in lowercase, and any spelling of it can log in', async () => {
    const email = newEmail();
    const { user } = await registered(`  ${email.toUpperCase()} `);

    expect(user.email).toBe(email);
    await login({ email: ` ${email.toUpperCase()}`, password: PASSWORD }).expect(200);
  });

  it('refuses an email that exists, also in another spelling', async () => {
    const email = newEmail();
    await registered(email);
    const response = await register({
      email: email.toUpperCase(),
      password: 'another-password',
      name: 'Other',
    }).expect(409);

    expect(response.body).toMatchObject({ error: { code: 'EMAIL_TAKEN' } });
    // The first account is unchanged.
    await login({ email, password: PASSWORD }).expect(200);
  });

  it('creates one user when 10 requests with the same email arrive at once', async () => {
    const email = newEmail();
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => register({ email, password: PASSWORD, name: 'Asha' })),
    );

    expect(responses.map(({ status }) => status).sort()).toEqual([
      201,
      ...Array<number>(9).fill(409),
    ]);
    expect(await database.select().from(users).where(eq(users.email, email))).toHaveLength(1);
  });

  it('always creates a customer', async () => {
    const response = await register({
      email: newEmail(),
      password: PASSWORD,
      name: 'Asha',
      role: 'admin',
      is_eval: true,
    }).expect(201);
    const { user } = response.body as RegisterResponse;

    expect(user.role).toBe('customer');
    const [row] = await database.select().from(users).where(eq(users.id, user.id));
    expect(row).toMatchObject({ role: 'customer', isEval: false });
  });

  it('accepts the shortest and longest password and name', async () => {
    await register({ email: newEmail(), password: 'p'.repeat(8), name: 'A' }).expect(201);
    await register({
      email: newEmail(),
      password: 'p'.repeat(128),
      name: 'A'.repeat(100),
    }).expect(201);
  });

  it.each([
    { field: 'email', value: undefined },
    { field: 'email', value: 'not-an-email' },
    { field: 'email', value: ['a@example.com'] },
    { field: 'email', value: '\ud800a@example.com' },
    { field: 'password', value: undefined },
    { field: 'password', value: 'p'.repeat(7) },
    { field: 'password', value: 'p'.repeat(129) },
    { field: 'password', value: 12345678 },
    { field: 'name', value: undefined },
    { field: 'name', value: '   ' },
    { field: 'name', value: 'A'.repeat(101) },
    { field: 'name', value: 'As\0ha' },
    { field: 'name', value: 'Asha\ud800' },
    { field: 'name', value: { first: 'Asha' } },
  ])('refuses $field = $value', async ({ field, value }) => {
    const valid = { email: newEmail(), password: PASSWORD, name: 'Asha' };
    const response = await register({ ...valid, [field]: value }).expect(400);
    const { error } = response.body as {
      error: { code: string; details: { fields: { field: string }[] } };
    };

    expect(error.code).toBe('VALIDATION_FAILED');
    expect(new Set(error.details.fields.map((problem) => problem.field))).toEqual(new Set([field]));
  });
});

describe('POST /api/auth/login', () => {
  it('gives the same answer for every failed login', async () => {
    const { user } = await registered();
    const evalUser = await createUser(database, 'customer');
    const attempts = [
      { email: user.email, password: 'wrong-password' },
      { email: user.email, password: 'short' },
      { email: newEmail(), password: PASSWORD },
      // Users of the eval hook have no password.
      { email: evalUser.email, password: PASSWORD },
    ];

    for (const attempt of attempts) {
      const response = await login(attempt).expect(401);
      expect(response.body).toMatchObject({
        error: { code: 'UNAUTHENTICATED', message: 'Wrong email or password.', details: {} },
      });
    }
  });

  it.each([
    { email: 'not-an-email', password: PASSWORD },
    { email: '\ud800a@example.com', password: PASSWORD },
    { email: 'a@example.com', password: '' },
    { email: 'a@example.com' },
    {},
  ])('refuses %j as invalid input', async (body) => {
    const response = await login(body).expect(400);

    expect(response.body).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
  });

  it('names the restaurant of its owner in the user and in the token', async () => {
    const owner = await createUser(database, 'restaurant');
    const passwordHash = await testApp.app.get(PasswordService).hash(PASSWORD);
    await database.update(users).set({ passwordHash }).where(eq(users.id, owner.id));
    const [restaurant] = await database
      .insert(restaurants)
      .values(restaurantOf(owner.id))
      .returning();

    const response = await login({ email: owner.email, password: PASSWORD }).expect(200);
    const { user, token } = response.body as LoginResponse;

    expect(user).toMatchObject({ role: 'restaurant', restaurant_id: restaurant!.id });
    expect(new JwtService().decode<object>(token)).toMatchObject({
      sub: owner.id,
      role: 'restaurant',
      restaurant_id: restaurant!.id,
    });
    expect((await me(token).expect(200)).body).toEqual({ user });
  });
});

describe('GET /api/auth/me', () => {
  it('needs a token', async () => {
    await http().get('/api/auth/me').expect(401);
  });

  it('refuses the token of a user who no longer exists', async () => {
    const { user, token } = await registered();
    await database.delete(users).where(eq(users.id, user.id));
    const response = await me(token).expect(401);

    expect(response.body).toMatchObject({ error: { code: 'UNAUTHENTICATED' } });
  });
});
