import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { AppConfig } from '../../src/common/config/app-config';
import {
  ConfigError,
  JWT_SECRET_PLACEHOLDER,
  loadConfig,
} from '../../src/common/config/load-config';

// Master plan §24
const ALL_VARIABLES = [
  'NODE_ENV',
  'PORT',
  'PROCESS_ROLE',
  'DATABASE_URL',
  'REDIS_URL',
  'JWT_SECRET',
  'JWT_EXPIRES_IN',
  'ADMIN_EMAIL',
  'ADMIN_PASSWORD',
  'WEBHOOK_SECRET',
  'WEBHOOK_TOLERANCE_SECONDS',
  'EVAL_HOOKS_ENABLED',
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
  'OFFER_TIMEOUT_SECONDS',
  'RIDER_OFFLINE_SECONDS',
  'DISPATCH_RADII_KM',
  'UNPAID_ORDER_TIMEOUT_MINUTES',
  'WORKER_CONCURRENCY',
  'CORS_ORIGINS',
  'METRICS_TOKEN',
];

const required = {
  DATABASE_URL: 'postgres://user:db-password@localhost:5432/tomato',
  REDIS_URL: 'redis://:redis-password@localhost:6379',
  JWT_SECRET: 'a'.repeat(32),
  WEBHOOK_SECRET: 'webhook-secret',
};

const exampleFile = parseEnv(readFileSync(join(__dirname, '../../../../.env.example'), 'utf8'));

function errorMessage(env: NodeJS.ProcessEnv): string {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error.message;
    throw error;
  }
  throw new Error('Expected loadConfig to throw');
}

describe('loadConfig', () => {
  it('uses the defaults when only the required variables are set', () => {
    expect({ ...loadConfig(required) }).toEqual({
      ...required,
      NODE_ENV: 'development',
      PORT: 3000,
      PROCESS_ROLE: 'all',
      JWT_EXPIRES_IN: '24h',
      ADMIN_EMAIL: undefined,
      ADMIN_PASSWORD: undefined,
      WEBHOOK_TOLERANCE_SECONDS: 300,
      EVAL_HOOKS_ENABLED: false,
      GEMINI_API_KEY: undefined,
      GEMINI_MODEL: 'gemini-3.5-flash-lite',
      OFFER_TIMEOUT_SECONDS: 30,
      RIDER_OFFLINE_SECONDS: 60,
      DISPATCH_RADII_KM: [2, 4, 7],
      UNPAID_ORDER_TIMEOUT_MINUTES: 15,
      WORKER_CONCURRENCY: 20,
      CORS_ORIGINS: [],
      METRICS_TOKEN: undefined,
    });
  });

  it('parses numbers, booleans and lists', () => {
    const config = loadConfig({
      ...required,
      PORT: '8080',
      EVAL_HOOKS_ENABLED: 'true',
      DISPATCH_RADII_KM: '1.5, 3',
      CORS_ORIGINS: 'https://a.example, http://localhost:5173',
    });

    expect(config.PORT).toBe(8080);
    expect(config.EVAL_HOOKS_ENABLED).toBe(true);
    expect(config.DISPATCH_RADII_KM).toEqual([1.5, 3]);
    expect(config.CORS_ORIGINS).toEqual(['https://a.example', 'http://localhost:5173']);
  });

  it('reads "false" as false', () => {
    expect(loadConfig({ ...required, EVAL_HOOKS_ENABLED: 'false' }).EVAL_HOOKS_ENABLED).toBe(false);
  });

  it('ignores variables that are not part of the configuration', () => {
    expect(loadConfig({ ...required, PATH: '/bin' })).not.toHaveProperty('PATH');
  });

  it.each(Object.keys(required))('fails when %s is missing or empty', (name) => {
    const expected = `Invalid configuration:\n- ${name} is required but not set`;

    expect(errorMessage({ ...required, [name]: undefined })).toBe(expected);
    expect(errorMessage({ ...required, [name]: '' })).toBe(expected);
  });

  it.each([
    ['NODE_ENV', 'staging'],
    ['PORT', 'abc'],
    ['PORT', '0'],
    ['PORT', '65536'],
    ['PORT', '1e3'],
    ['PROCESS_ROLE', 'web'],
    ['DATABASE_URL', 'mysql://localhost/tomato'],
    ['REDIS_URL', 'http://localhost:6379'],
    ['JWT_SECRET', 'a'.repeat(31)],
    ['JWT_EXPIRES_IN', '3600'],
    ['WEBHOOK_TOLERANCE_SECONDS', '-1'],
    ['EVAL_HOOKS_ENABLED', 'yes'],
    ['OFFER_TIMEOUT_SECONDS', '0'],
    ['RIDER_OFFLINE_SECONDS', '1.5'],
    ['DISPATCH_RADII_KM', '4,2,7'],
    ['DISPATCH_RADII_KM', '0,2'],
    ['DISPATCH_RADII_KM', '2,,7'],
    ['UNPAID_ORDER_TIMEOUT_MINUTES', '15m'],
    ['WORKER_CONCURRENCY', '0'],
    ['CORS_ORIGINS', '*'],
    ['CORS_ORIGINS', 'https://a.example/'],
  ])('fails when %s is "%s"', (name, value) => {
    const problems = errorMessage({ ...required, [name]: value })
      .split('\n- ')
      .slice(1);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(new RegExp(`${name} must be|${name} must start with`));
  });

  it('reports every problem at once', () => {
    const message = errorMessage({ ...required, PORT: 'abc', REDIS_URL: undefined });

    expect(message).toContain('PORT must be');
    expect(message).toContain('REDIS_URL is required');
  });

  it('never prints the value of a bad variable', () => {
    const message = errorMessage({
      DATABASE_URL: 'mysql://user:hidden-1@localhost',
      REDIS_URL: 'http://:hidden-2@localhost',
      JWT_SECRET: 'hidden-3',
      WEBHOOK_SECRET: 'hidden-4',
      PORT: 'hidden-5',
    });

    expect(message).toContain('JWT_SECRET');
    expect(message).not.toContain('hidden');
  });

  it('reads the first admin, with the email in lowercase', () => {
    const admin = { ADMIN_EMAIL: ' Ops@Example.com ', ADMIN_PASSWORD: ' admin password ' };

    expect(loadConfig({ ...required, ...admin })).toMatchObject({
      ADMIN_EMAIL: 'ops@example.com',
      ADMIN_PASSWORD: ' admin password ',
    });
  });

  it.each([
    [{ ADMIN_EMAIL: 'ops@example.com' }, 'must be set together'],
    [{ ADMIN_PASSWORD: 'hidden-password' }, 'must be set together'],
    [{ ADMIN_EMAIL: 'ops@example.com', ADMIN_PASSWORD: ' ' }, 'must be set together'],
    [{ ADMIN_EMAIL: 'hidden', ADMIN_PASSWORD: 'hidden-password' }, 'ADMIN_EMAIL must be an email'],
    [{ ADMIN_EMAIL: 'ops@example.com', ADMIN_PASSWORD: 'hidden' }, 'ADMIN_PASSWORD must be 8 to'],
  ])('refuses the first admin %j', (admin, problem) => {
    const message = errorMessage({ ...required, ...admin });

    expect(message.split('\n- ')).toHaveLength(2);
    expect(message).toContain(problem);
    expect(message).not.toContain('hidden');
  });

  it('accepts the public JWT placeholder in development but not in production', () => {
    const env = { ...required, JWT_SECRET: JWT_SECRET_PLACEHOLDER };

    expect(loadConfig(env).JWT_SECRET).toBe(JWT_SECRET_PLACEHOLDER);
    expect(errorMessage({ ...env, NODE_ENV: 'production' })).toContain('JWT_SECRET must not be');
  });
});

describe('.env.example', () => {
  it('lists every variable, and so does AppConfig', () => {
    expect(Object.keys(exampleFile).sort()).toEqual([...ALL_VARIABLES].sort());
    expect(Object.keys(new AppConfig()).sort()).toEqual([...ALL_VARIABLES].sort());
  });

  it('works as it is, and contains the JWT placeholder that production refuses', () => {
    expect(loadConfig(exampleFile).EVAL_HOOKS_ENABLED).toBe(true);
    expect(exampleFile.JWT_SECRET).toBe(JWT_SECRET_PLACEHOLDER);
  });
});
