// Checks a running deployment from the outside, after every deploy. Each run leaves three test users
// (a rider, a restaurant owner and a customer), one delivered order with two questions to the AI support,
// and one cancelled order, which waits for its refund, in its database.
// Usage: npm run smoke -- https://<live URL>
// The secret of the webhook is WEBHOOK_SECRET from the environment, or the public value of the brief.
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const REQUEST_LIMIT_MS = 10_000;
// The worker needs less than a second. The sweeper repairs a missed job within 10.
const OFFER_LIMIT_MS = 10_000;
const OFFER_INTERVAL_MS = 500;
// An event needs less than a second. A proxy that holds events back would exceed this.
const EVENT_LIMIT_MS = 5_000;
// In an empty part of the Atlantic, so that no real order is ever offered to a rider of a check. Another
// place in every run: the rider of the last run can still be online, and would get the order.
const TEST_PLACE = { lat: randomBetween(-10, 0), lng: randomBetween(-30, -20) };
// About 100 m further north, for a rider who moves.
const NEXT_PLACE = { ...TEST_PLACE, lat: Number((TEST_PLACE.lat + 0.001).toFixed(6)) };
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test';

const baseUrl = parseBaseUrl(process.argv[2]);
if (!baseUrl) {
  console.error('Usage: npm run smoke -- <URL>, such as https://example.com');
  process.exit(1);
}

/** With 6 decimals, which is about 10 cm. */
function randomBetween(from, to) {
  return Number((from + Math.random() * (to - from)).toFixed(6));
}

/** Only the origin is used, so a final slash in the argument does not matter. */
function parseBaseUrl(text) {
  const url = URL.canParse(text ?? '') ? new URL(text) : null;
  return url && ['http:', 'https:'].includes(url.protocol) ? url.origin : null;
}

/** A GET request, or a POST request if there is a body to send. */
async function request(path, { json, token, idempotencyKey, signature, lastEventId }, signal) {
  try {
    return await fetch(baseUrl + path, {
      method: json ? 'POST' : 'GET',
      headers: {
        ...(json && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }),
        ...(signature && { 'X-Signature': signature }),
        ...(lastEventId && { 'Last-Event-ID': lastEventId }),
      },
      body: json && JSON.stringify(json),
      // A redirect would mean that something else answers at this address.
      redirect: 'manual',
      signal,
    });
  } catch (error) {
    // fetch() only says "fetch failed"; the reason is in the cause.
    throw new Error(`No answer: ${error.cause?.code ?? error.message}`, { cause: error });
  }
}

async function send(path, expectedStatus, options = {}) {
  const response = await request(path, options, AbortSignal.timeout(REQUEST_LIMIT_MS));
  const body = await response.text();
  assertStatus(response, expectedStatus, body);
  return { headers: response.headers, body };
}

function assertStatus({ status }, expectedStatus, body) {
  assert.equal(
    status,
    expectedStatus,
    `Expected status ${expectedStatus}, got ${status}: ${excerpt(body)}`,
  );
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

/** The request for an order of two items, with the price of one. */
async function newOrder(idempotencyKey) {
  const { restaurant, customer } = actors;
  const { token } = customer;
  const item = await step('Read the menu', async () => {
    const { json } = await sendForJson(`/api/restaurants/${restaurant.id}/menu`, 200, { token });
    assert.ok(json?.items?.length > 0, 'the menu is empty');
    return json.items[0];
  });
  const json = {
    restaurant_id: restaurant.id,
    items: [{ menu_item_id: item.id, quantity: 2 }],
    delivery: TEST_PLACE,
  };
  return { request: { token, idempotencyKey, json }, price: item.price };
}

function createOrder({ request, price }) {
  return step('Create an order', async () => {
    const { json } = await sendForJson('/api/orders', 201, request);
    assert.ok(json?.id, 'the order has no id');
    assert.equal(json.status, 'PLACED', 'wrong status');
    assert.ok(typeof json.total === 'number' && json.total > 0, 'wrong total');
    assert.equal(json.pricing?.subtotal, 2 * price, 'the subtotal does not match the menu');
    return json;
  });
}

const paymentOf = (order) => ({
  id: `evt_smoke_${randomUUID()}`,
  type: 'payment.succeeded',
  data: { order_id: order.id, amount: order.total },
});

/** Sends the signed webhook of the payment, and returns it. */
async function pay(payment) {
  const webhook = { json: payment, signature: signatureOf(payment, WEBHOOK_SECRET) };
  await step('Pay the order', async () => {
    const { json } = await sendForJson('/api/payments/webhook', 200, webhook);
    assert.deepEqual(json, { received: true, result: 'processed' });
  });
  return webhook;
}

/** Asks for the offers of the rider until the order is among them. Returns the id of the offer. */
async function waitForOffer(rider, orderId) {
  const deadline = Date.now() + OFFER_LIMIT_MS;
  while (Date.now() < deadline) {
    const { json } = await sendForJson(`/api/riders/${rider.id}/offers`, 200, {
      token: rider.token,
    });
    const offer = json?.offers?.find(({ order_id }) => order_id === orderId);
    if (offer) {
      assert.ok(offer.offer_id, 'the offer has no offer_id');
      return offer.offer_id;
    }
    await sleep(OFFER_INTERVAL_MS);
  }
  throw new Error(`no offer within ${OFFER_LIMIT_MS / 1000} s. Is the worker running?`);
}

/** The events of a stream, without the comments that keep the connection open. */
async function* eventsOf(body) {
  let rest = '';
  for await (const text of body.pipeThrough(new TextDecoderStream())) {
    const blocks = (rest + text).split('\n\n');
    rest = blocks.pop();
    for (const block of blocks) {
      const fields = Object.fromEntries(
        block.split('\n').map((line) => line.split(/: ?(.*)/s).slice(0, 2)),
      );
      if (!fields.data) continue;
      yield { id: fields.id, type: fields.event, data: JSON.parse(fields.data) };
    }
  }
}

/**
 * Opens the tracking stream of an order, runs the work with it, and closes it. An open stream would
 * keep this process running.
 */
async function withStream(orderId, options, work) {
  const connection = new AbortController();
  // Only until the headers arrive: the stream itself stays open for longer.
  const timer = setTimeout(
    () => connection.abort(new Error(`no headers within ${REQUEST_LIMIT_MS / 1000} s`)),
    REQUEST_LIMIT_MS,
  );
  try {
    const events = await step('Open the stream', async () => {
      const response = await request(`/api/orders/${orderId}/track`, options, connection.signal);
      if (response.status !== 200) assertStatus(response, 200, await response.text());
      clearTimeout(timer);
      const type = response.headers.get('Content-Type') ?? '';
      assert.ok(type.startsWith('text/event-stream'), `wrong Content-Type: ${type}`);
      return eventsOf(response.body);
    });
    return await work(events);
  } finally {
    clearTimeout(timer);
    connection.abort();
  }
}

/** The next event, or nothing after the end of the stream. */
async function nextEvent(events, deadline) {
  let timer;
  const late = new Promise((_, reject) => {
    const fail = () => reject(new Error(`nothing within ${EVENT_LIMIT_MS / 1000} s`));
    timer = setTimeout(fail, deadline - Date.now());
  });
  try {
    return (await Promise.race([events.next(), late])).value;
  } finally {
    clearTimeout(timer);
  }
}

/** Waits for an event of this type with this data. No other event of the order may come before it. */
function expectEvent(events, type, data) {
  return step(`Wait for the event ${type} ${JSON.stringify(data)}`, async () => {
    const deadline = Date.now() + EVENT_LIMIT_MS;
    const isWanted = (event) =>
      event.type === type &&
      Object.entries(data).every(([key, value]) => event.data[key] === value);
    for (;;) {
      const event = await nextEvent(events, deadline);
      assert.ok(event, 'the stream has ended');
      if (isWanted(event)) return event;
      // These can come at any time. The stored location of the rider follows the assignment.
      if (['eta', 'dispatch', 'location'].includes(event.type)) continue;
      throw new Error(`got ${event.type} ${excerpt(JSON.stringify(event.data))}`);
    }
  });
}

/** The last event, after which the server closes the stream. */
async function expectEnd(events) {
  await expectEvent(events, 'end', { status: 'DELIVERED' });
  await step('Wait for the end of the stream', async () => {
    const event = await nextEvent(events, Date.now() + EVENT_LIMIT_MS);
    assert.equal(event, undefined, `got ${event?.type}`);
  });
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

    // Always the same key: the customer is new in every run, and each customer has their own keys.
    const wanted = await newOrder('smoke-1');
    const order = await createOrder(wanted);
    const path = `/api/orders/${order.id}`;

    await step('Repeat with the same key', async () => {
      const { headers, json } = await sendForJson('/api/orders', 201, wanted.request);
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

    const payment = paymentOf(order);
    // The same event as the payment below, which would fail if this one were saved.
    await step('Send a forged webhook', async () => {
      const { json } = await sendForJson('/api/payments/webhook', 400, {
        json: payment,
        signature: signatureOf(payment, `not ${WEBHOOK_SECRET}`),
      });
      assert.equal(json?.error?.code, 'INVALID_SIGNATURE');
    });

    const webhook = await pay(payment);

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

  '/api/riders/:id/offers: a rider gets an order and delivers it, and its stream shows it':
    async () => {
      assert.ok(actors, 'No rider to deliver an order, because the check of the eval hook failed');
      const { token } = actors.customer;
      const order = await createOrder(await newOrder('smoke-2'));
      await pay(paymentOf(order));

      const lastEventId = await withStream(order.id, { token }, async (events) => {
        const { id } = await expectEvent(events, 'snapshot', { id: order.id, status: 'ACCEPTED' });
        await deliver(order, events);
        await expectEnd(events);
        return id;
      });

      // As after a lost connection: everything that came after the first snapshot.
      await step('Connect again', () =>
        withStream(order.id, { token, lastEventId }, async (events) => {
          await expectEvent(events, 'status', { status: 'READY' });
          await expectEvent(events, 'assignment', {});
          await expectEvent(events, 'status', { status: 'PICKED_UP' });
          await expectEvent(events, 'status', { status: 'DELIVERED' });
          await expectEvent(events, 'snapshot', { id: order.id, status: 'DELIVERED' });
          await expectEnd(events);
        }),
      );
    },
};

/** Brings a paid order to the customer. Each step must be in the stream before the next one starts. */
async function deliver(order, events) {
  const { rider, restaurant, customer } = actors;
  const setStatus = async (status, { token }) => {
    await step(`Change the status to ${status}`, async () => {
      const { json } = await sendForJson(`/api/orders/${order.id}/status`, 200, {
        token,
        json: { status },
      });
      assert.equal(json?.status, status, 'wrong status');
    });
    await expectEvent(events, 'status', { status });
  };
  // A failure of Gemini is no failed deploy: our own code then writes the answer.
  const ask = (status, body) =>
    step(`Ask about the order that is ${status}`, async () => {
      const { json } = await sendForJson('/api/support/ask', 200, {
        token: customer.token,
        json: { question: 'Where is my order?', ...body },
      });
      assert.equal(json?.order_id, order.id, 'wrong order_id');
      assert.equal(json.status, status, 'wrong status');
      assert.ok(typeof json.answer === 'string' && json.answer.trim(), 'the answer is empty');
      const reason = json.fallback_reason ? ` (${json.fallback_reason})` : '';
      console.log(`info    AI support, ${status}: ${json.mode}${reason}`);
    });
  const sendLocation = (name, json) =>
    step(name, () => send(`/api/riders/${rider.id}/location`, 202, { token: rider.token, json }));

  // The last location can be too old if the server was slow.
  await sendLocation('Send a location before the order is READY', TEST_PLACE);
  await setStatus('READY', restaurant);
  const offerId = await step('Wait for the offer', () => waitForOffer(rider, order.id));

  const accept = (name) =>
    step(name, async () => {
      const path = `/api/riders/${rider.id}/offers/${offerId}/accept`;
      // The endpoint ignores the body.
      const { json } = await sendForJson(path, 200, { token: rider.token, json: {} });
      assert.equal(json?.order_id, order.id, 'wrong order_id');
      assert.equal(json.status, 'ACCEPTED', 'wrong status');
    });
  await accept('Accept the offer');
  const { data } = await expectEvent(events, 'assignment', {});
  assert.equal(data.rider?.id, rider.id, 'The event assignment has the wrong rider');
  await accept('Accept the offer again');

  const readOrder = (name, status) =>
    step(name, async () => {
      const { token } = customer;
      const { json } = await sendForJson(`/api/orders/${order.id}`, 200, { token });
      assert.equal(json?.status, status, 'wrong status');
      assert.equal(json.rider?.id, rider.id, 'wrong rider');
    });
  await readOrder('Read the assigned order', 'READY');
  await sendLocation('Send a location on the way', NEXT_PLACE);
  await expectEvent(events, 'location', NEXT_PLACE);
  await setStatus('PICKED_UP', rider);
  // Without an order_id, it is about the newest order that has not ended.
  await ask('PICKED_UP', {});
  await setStatus('DELIVERED', rider);
  await readOrder('Read the delivered order', 'DELIVERED');
  await ask('DELIVERED', { order_id: order.id });
}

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
