// Checks a running deployment from the outside, after every deploy. Each run leaves three test users
// (a rider, a restaurant owner and a customer) and one cancelled order, which waits for its refund, in
// its database.
// Usage: npm run smoke -- https://<live URL>
// The secret of the webhook is WEBHOOK_SECRET from the environment, or the public value of the brief.
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';

const REQUEST_LIMIT_MS = 10_000;
// In the ocean, so that no real order is ever offered to a rider that a check left online.
const TEST_PLACE = { lat: 0, lng: 0 };
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test';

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
async function send(path, expectedStatus, { json, token, idempotencyKey, signature } = {}) {
  let response;
  try {
    response = await fetch(baseUrl + path, {
      method: json ? 'POST' : 'GET',
      headers: {
        ...(json && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }),
        ...(signature && { 'X-Signature': signature }),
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

/**
 * The X-Signature header for this body, as docs/BRIEF.md describes it. Not with sign() of the API: a
 * mistake there would be on both sides and stay hidden.
 */
function signatureOf(json, secret) {
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', secret)
    .update(`${t}.${JSON.stringify(json)}`)
    .digest('hex');
  return `t=${t},v1=${v1}`;
}

/** Runs one part of a check. Its name is added to the error if it fails. */
async function step(name, run) {
  try {
    return await run();
  } catch (error) {
    throw new Error(`${name}: ${error.message}`, { cause: error });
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

// One rider, restaurant and customer with working tokens, once the check of the eval hook has passed.
let actors;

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
      await step(`Token of the ${role}`, () => checkToken(role, json[list][0]));
    }
    actors = {
      rider: json.riders[0],
      restaurant: json.restaurants[0],
      customer: json.customers[0],
    };
  },

  '/api/riders/:id/location: stores the location of a rider': async () => {
    assert.ok(actors, 'No rider to send a location, because the check of the eval hook failed');
    const { rider, customer } = actors;
    const { token } = rider;
    const path = `/api/riders/${rider.id}/location`;

    await step('Send a location', async () => {
      const { json } = await sendForJson(path, 202, { token, json: TEST_PLACE });
      assert.equal(json?.accepted, true, 'wrong accepted');
      assert.equal(json.online, true, 'wrong online');
      assert.ok(!Number.isNaN(Date.parse(json.server_time)), 'server_time is not a time');
    });

    await step('Send a latitude of 91', async () => {
      const { json } = await sendForJson(path, 400, { token, json: { ...TEST_PLACE, lat: 91 } });
      assert.equal(json?.error?.code, 'VALIDATION_FAILED');
      const fields = json.error.details?.fields?.map(({ field }) => field);
      assert.deepEqual(fields, ['lat'], 'the error does not name lat');
    });

    // The server compares this id only with the token, so the other rider does not have to exist.
    await step('Send the location of another rider', async () => {
      const { json } = await sendForJson(`/api/riders/${randomUUID()}/location`, 404, {
        token,
        json: TEST_PLACE,
      });
      assert.equal(json?.error?.code, 'NOT_FOUND');
    });

    await step('Send a location as a customer', async () => {
      const { json } = await sendForJson(path, 403, { token: customer.token, json: TEST_PLACE });
      assert.equal(json?.error?.code, 'FORBIDDEN');
    });
  },

  '/api/orders: creates, pays and cancels an order': async () => {
    assert.ok(actors, 'No actors to order with, because the check of the eval hook failed');
    const { restaurant, customer } = actors;
    const { token } = customer;

    const item = await step('Read the menu', async () => {
      const { json } = await sendForJson(`/api/restaurants/${restaurant.id}/menu`, 200, { token });
      assert.ok(json?.items?.length > 0, 'the menu is empty');
      return json.items[0];
    });

    const newOrder = {
      token,
      // Always the same: the customer is new in every run, and each customer has their own keys.
      idempotencyKey: 'smoke-1',
      json: {
        restaurant_id: restaurant.id,
        items: [{ menu_item_id: item.id, quantity: 2 }],
        delivery: TEST_PLACE,
      },
    };
    const order = await step('Create an order', async () => {
      const { json } = await sendForJson('/api/orders', 201, newOrder);
      assert.ok(json?.id, 'the order has no id');
      assert.equal(json.status, 'PLACED', 'wrong status');
      assert.ok(typeof json.total === 'number' && json.total > 0, 'wrong total');
      assert.equal(json.pricing?.subtotal, 2 * item.price, 'the subtotal does not match the menu');
      return json;
    });
    const path = `/api/orders/${order.id}`;

    await step('Repeat with the same key', async () => {
      const { headers, json } = await sendForJson('/api/orders', 201, newOrder);
      assert.equal(json?.id, order.id, 'a second order was created');
      assert.equal(headers.get('Idempotent-Replayed'), 'true', 'wrong Idempotent-Replayed header');
    });

    await step('Read the order', async () => {
      const { json } = await sendForJson(path, 200, { token });
      const { id, status, total } = json ?? {};
      assert.deepEqual(
        { id, status, total },
        { id: order.id, status: 'PLACED', total: order.total },
      );
    });

    await step('Accept without a payment', async () => {
      const { json } = await sendForJson(`${path}/status`, 409, {
        token: restaurant.token,
        json: { status: 'ACCEPTED' },
      });
      assert.equal(json?.error?.code, 'PAYMENT_REQUIRED');
    });

    const payment = {
      id: `evt_smoke_${randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    };
    // The same event as the payment below, which would fail if this one were saved.
    await step('Send a forged webhook', async () => {
      const { json } = await sendForJson('/api/payments/webhook', 400, {
        json: payment,
        signature: signatureOf(payment, `not ${WEBHOOK_SECRET}`),
      });
      assert.equal(json?.error?.code, 'INVALID_SIGNATURE');
    });

    const webhook = { json: payment, signature: signatureOf(payment, WEBHOOK_SECRET) };
    await step('Pay the order', async () => {
      const { json } = await sendForJson('/api/payments/webhook', 200, webhook);
      assert.deepEqual(json, { received: true, result: 'processed' });
    });

    await step('Read the paid order', async () => {
      const { json } = await sendForJson(path, 200, { token });
      assert.equal(json?.status, 'ACCEPTED', 'wrong status');
      assert.equal(json.payment_status, 'SUCCEEDED', 'wrong payment_status');
    });

    await step('Repeat the webhook', async () => {
      const { json } = await sendForJson('/api/payments/webhook', 409, webhook);
      assert.equal(json?.error?.code, 'DUPLICATE_EVENT');
    });

    await step('Cancel the order', async () => {
      const { json } = await sendForJson(`${path}/status`, 200, {
        token,
        json: { status: 'CANCELLED' },
      });
      assert.equal(json?.status, 'CANCELLED', 'wrong status');
      assert.equal(json.cancelled_by, 'customer', 'wrong cancelled_by');
      assert.equal(json.payment_status, 'REFUND_PENDING', 'wrong payment_status');
    });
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
