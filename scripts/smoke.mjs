// Checks a running deployment from the outside, after every deploy. Each run leaves three test users
// (a rider, a restaurant owner and a customer) in its database.
// Usage: npm run smoke -- https://<live URL>
import assert from 'node:assert/strict';

const REQUEST_LIMIT_MS = 10_000;
// In the ocean, so that no real order is ever offered to a rider that a check left online.
const TEST_PLACE = { lat: 0, lng: 0 };

const baseUrl = parseBaseUrl(process.argv[2]);
if (!baseUrl) {
  console.error('Usage: npm run smoke -- <URL>, such as https://example.com');
  process.exit(1);
}

/** Only the origin is used, so a final slash in the argument does not matter. */
function parseBaseUrl(text) {
  const url = URL.canParse(text ?? '') ? new URL(text) : null;
  return url && ['http:', 'https:'].includes(url.protocol) ? url.origin : null;
}

/** Sends a GET request, or a POST request if there is a body to send. */
async function send(path, expectedStatus, { json, token } = {}) {
  let response;
  try {
    response = await fetch(baseUrl + path, {
      method: json ? 'POST' : 'GET',
      headers: {
        ...(json && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: json && JSON.stringify(json),
      // A redirect would mean that something else answers at this address.
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_LIMIT_MS),
    });
  } catch (error) {
    // fetch() only says "fetch failed"; the reason is in the cause.
    throw new Error(`No answer: ${error.cause?.code ?? error.message}`, { cause: error });
  }
  const body = await response.text();
  assert.equal(
    response.status,
    expectedStatus,
    `Expected status ${expectedStatus}, got ${response.status}: ${excerpt(body)}`,
  );
  return { headers: response.headers, body };
}

/** The start of a response for an error message. Access tokens, which start with "eyJ", are hidden. */
function excerpt(body) {
  return body.replace(/eyJ[\w.-]+/g, '[token]').slice(0, 500);
}

async function sendForJson(path, expectedStatus, options) {
  const { headers, body } = await send(path, expectedStatus, options);
  try {
    return { headers, json: JSON.parse(body) };
  } catch {
    throw new Error(`The response is not JSON: ${excerpt(body)}`);
  }
}

/** Checks that the token belongs to this actor. A restaurant's token belongs to its owner. */
async function checkToken(role, { id, token }) {
  assert.ok(id, 'the actor has no id');
  const { json } = await sendForJson('/api/auth/me', 200, { token });
  const user = json?.user;
  assert.equal(user?.role, role, 'wrong role');
  assert.equal(role === 'restaurant' ? user.restaurant_id : user.id, id, 'wrong id');
}

const checks = {
  '/health/live: the process is running': async () => {
    const { json } = await sendForJson('/health/live', 200);
    assert.deepEqual(json, { status: 'ok' });
  },

  '/health/ready: Postgres and Redis are reachable': async () => {
    const { json } = await sendForJson('/health/ready', 200);
    assert.deepEqual(json, { status: 'ok', checks: { postgres: 'up', redis: 'up' } });
  },

  '/docs: the documentation page loads': async () => {
    const { body } = await send('/docs', 200);
    assert.ok(body.includes('swagger-ui'), 'The page is not the API documentation');
  },

  '/docs-json: the OpenAPI document lists the endpoints': async () => {
    const { json } = await sendForJson('/docs-json', 200);
    assert.ok(json?.openapi, 'The response is not an OpenAPI document');
    assert.ok(json.paths?.['/health/live'], 'The document does not list /health/live');
  },

  'an unknown route returns the standard error': async () => {
    const { headers, json } = await sendForJson('/smoke-test-unknown-route', 404);
    const error = json?.error;
    assert.equal(error?.code, 'ROUTE_NOT_FOUND');
    for (const field of ['message', 'details', 'request_id', 'timestamp']) {
      assert.ok(field in error, `The error has no "${field}"`);
    }
    assert.ok(error.request_id, 'request_id is empty');
    assert.equal(
      error.request_id,
      headers.get('X-Request-Id'),
      'request_id differs from the X-Request-Id header',
    );
  },

  '/api/eval/actors: creates actors, and their tokens work': async () => {
    const counts = { riders: 1, restaurants: 1, customers: 1 };
    const { json } = await sendForJson('/api/eval/actors', 201, {
      json: { ...counts, near: TEST_PLACE },
    });
    for (const [list, role] of [
      ['riders', 'rider'],
      ['restaurants', 'restaurant'],
      ['customers', 'customer'],
    ]) {
      assert.equal(json?.[list]?.length, 1, `The response does not contain one of "${list}"`);
      try {
        await checkToken(role, json[list][0]);
      } catch (error) {
        throw new Error(`Token of the ${role}: ${error.message}`, { cause: error });
      }
    }
  },
};

let failed = false;
console.log(`Checking ${baseUrl}`);
for (const [name, check] of Object.entries(checks)) {
  try {
    await check();
    console.log(`ok      ${name}`);
  } catch (error) {
    failed = true;
    console.error(`FAILED  ${name}\n${error.message}`);
  }
}
process.exitCode = failed ? 1 : 0;
