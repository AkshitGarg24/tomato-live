// Checks a running deployment from the outside, after every deploy.
// Usage: npm run smoke -- https://<live URL>
import assert from 'node:assert/strict';

const REQUEST_LIMIT_MS = 10_000;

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

async function get(path, expectedStatus) {
  let response;
  try {
    response = await fetch(baseUrl + path, {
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
    `Expected status ${expectedStatus}, got ${response.status}: ${body.slice(0, 500)}`,
  );
  return { headers: response.headers, body };
}

async function getJson(path, expectedStatus) {
  const { headers, body } = await get(path, expectedStatus);
  try {
    return { headers, json: JSON.parse(body) };
  } catch {
    throw new Error(`The response is not JSON: ${body.slice(0, 500)}`);
  }
}

const checks = {
  '/health/live: the process is running': async () => {
    const { json } = await getJson('/health/live', 200);
    assert.deepEqual(json, { status: 'ok' });
  },

  '/health/ready: Postgres and Redis are reachable': async () => {
    const { json } = await getJson('/health/ready', 200);
    assert.deepEqual(json, { status: 'ok', checks: { postgres: 'up', redis: 'up' } });
  },

  '/docs: the documentation page loads': async () => {
    const { body } = await get('/docs', 200);
    assert.ok(body.includes('swagger-ui'), 'The page is not the API documentation');
  },

  '/docs-json: the OpenAPI document lists the endpoints': async () => {
    const { json } = await getJson('/docs-json', 200);
    assert.ok(json?.openapi, 'The response is not an OpenAPI document');
    assert.ok(json.paths?.['/health/live'], 'The document does not list /health/live');
  },

  'an unknown route returns the standard error': async () => {
    const { headers, json } = await getJson('/smoke-test-unknown-route', 404);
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
