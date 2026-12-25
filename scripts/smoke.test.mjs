import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./smoke.mjs', import.meta.url));
const REQUEST_ID = 'test-request-id';

let server;
let url;
let responses;
let users;

beforeEach(async () => {
  // Each token with the user that it belongs to.
  users = {
    'eyJ.rider': { id: 'rider-id', role: 'rider', restaurant_id: null },
    'eyJ.owner': { id: 'owner-id', role: 'restaurant', restaurant_id: 'restaurant-id' },
    'eyJ.customer': { id: 'customer-id', role: 'customer', restaurant_id: null },
  };
  responses = {
    '/health/live': { status: 200, body: { status: 'ok' } },
    '/health/ready': {
      status: 200,
      body: { status: 'ok', checks: { postgres: 'up', redis: 'up' } },
    },
    '/docs': { status: 200, body: '<div id="swagger-ui"></div>' },
    '/docs-json': { status: 200, body: { openapi: '3.0.0', paths: { '/health/live': {} } } },
    '/api/eval/actors': {
      status: 201,
      body: {
        riders: [{ id: 'rider-id', token: 'eyJ.rider', capacity: 2 }],
        restaurants: [{ id: 'restaurant-id', token: 'eyJ.owner' }],
        customers: [{ id: 'customer-id', token: 'eyJ.customer' }],
      },
    },
    unknown: { status: 404, body: { error: notFoundError() } },
  };
  server = createServer((req, res) => {
    const { status, body } =
      req.url === '/api/auth/me' ? me(req) : (responses[req.url] ?? responses.unknown);
    res.writeHead(status, { 'X-Request-Id': REQUEST_ID });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});
afterEach(() => stopServer());

function stopServer() {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(resolve));
}

function me(req) {
  const user = users[req.headers.authorization?.replace('Bearer ', '')];
  return user
    ? { status: 200, body: { user } }
    : { status: 401, body: { error: { code: 'UNAUTHENTICATED' } } };
}

function notFoundError() {
  return {
    code: 'ROUTE_NOT_FOUND',
    message: 'Route does not exist.',
    details: {},
    request_id: REQUEST_ID,
    timestamp: '2026-12-24T00:00:00.000Z',
  };
}

/** Not spawnSync: it would block this process, and the server above could not answer. */
function smoke(...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args]);
    let output = '';
    child.stdout.on('data', (data) => (output += data));
    child.stderr.on('data', (data) => (output += data));
    child.on('error', reject);
    child.on('close', (status) => {
      const count = (pattern) => output.match(pattern)?.length ?? 0;
      resolve({ status, output, ok: count(/^ok /gm), failed: count(/^FAILED /gm) });
    });
  });
}

test('passes for a healthy deployment, also with a final slash in the URL', async () => {
  for (const argument of [url, `${url}/`]) {
    const result = await smoke(argument);
    assert.equal(result.status, 0, result.output);
    assert.equal(result.ok, 6);
  }
});

test('fails when a store is down, and still runs the other checks', async () => {
  responses['/health/ready'] = { status: 503, body: { error: { code: 'SERVICE_UNAVAILABLE' } } };
  const result = await smoke(url);
  assert.equal(result.status, 1);
  assert.match(result.output, /FAILED {2}\/health\/ready/);
  assert.match(result.output, /got 503: .*SERVICE_UNAVAILABLE/);
  assert.equal(result.ok, 5);
});

test('fails when an unknown route does not return JSON', async () => {
  responses.unknown = { status: 404, body: '<h1>Not found</h1>' };
  const result = await smoke(url);
  assert.equal(result.status, 1);
  assert.match(result.output, /The response is not JSON: <h1>Not found/);
});

test('fails when a field of the standard error is missing', async () => {
  delete responses.unknown.body.error.timestamp;
  const result = await smoke(url);
  assert.equal(result.status, 1);
  assert.match(result.output, /The error has no "timestamp"/);
});

test('fails when request_id differs from the header', async () => {
  responses.unknown.body.error.request_id = 'another-id';
  const result = await smoke(url);
  assert.equal(result.status, 1);
  assert.match(result.output, /request_id differs/);
});

test('fails when the eval hook is off, and still runs the other checks', async () => {
  responses['/api/eval/actors'] = { status: 404, body: { error: { code: 'EVAL_DISABLED' } } };
  const result = await smoke(url);
  assert.equal(result.status, 1);
  assert.match(result.output, /got 404: .*EVAL_DISABLED/);
  assert.equal(result.ok, 5);
});

test('fails when a type of actor is missing', async () => {
  responses['/api/eval/actors'].body.customers = [];
  const result = await smoke(url);
  assert.equal(result.status, 1);
  assert.match(result.output, /does not contain one of "customers"/);
});

test('fails when an actor has no id, even if its user has none either', async () => {
  delete responses['/api/eval/actors'].body.riders[0].id;
  delete users['eyJ.rider'].id;
  const result = await smoke(url);
  assert.equal(result.status, 1);
  assert.match(result.output, /Token of the rider: the actor has no id/);
});

test('fails when a token is refused', async () => {
  delete users['eyJ.owner'];
  const result = await smoke(url);
  assert.equal(result.status, 1);
  assert.match(result.output, /Token of the restaurant: .*got 401: .*UNAUTHENTICATED/);
});

test('fails when a token belongs to another user or role', async () => {
  for (const [token, change, problem] of [
    ['eyJ.rider', { role: 'customer' }, /Token of the rider: wrong role/],
    ['eyJ.customer', { id: 'another-id' }, /Token of the customer: wrong id/],
    ['eyJ.owner', { restaurant_id: 'another-id' }, /Token of the restaurant: wrong id/],
  ]) {
    const original = users[token];
    users[token] = { ...original, ...change };
    const result = await smoke(url);
    users[token] = original;
    assert.equal(result.status, 1);
    assert.match(result.output, problem);
  }
});

test('never prints a token', async () => {
  responses['/api/eval/actors'].status = 200;
  const result = await smoke(url);
  assert.equal(result.status, 1);
  assert.match(result.output, /got 200: .*\[token\]/);
  assert.doesNotMatch(result.output, /eyJ/);
});

test('fails with the reason when nothing answers', async () => {
  await stopServer();
  const result = await smoke(url);
  assert.equal(result.status, 1);
  assert.equal(result.failed, 6);
  assert.match(result.output, /No answer: ECONNREFUSED/);
});

test('explains its usage when the URL is missing or invalid', async () => {
  for (const args of [[], ['example.com'], ['ftp://example.com']]) {
    const result = await smoke(...args);
    assert.equal(result.status, 1);
    assert.match(result.output, /Usage:/);
  }
});
