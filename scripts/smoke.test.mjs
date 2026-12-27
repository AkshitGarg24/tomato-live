import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./smoke.mjs', import.meta.url));
const REQUEST_ID = 'test-request-id';
const PUBLIC_SECRET = 'whsec_aiopen_r2_test';

let server;
let url;
let responses;
let users;
// The order flow of the fake server: its orders, and what a test can break.
let orders;
let orderBug;
// The offers of the fake server with their orders, and what a test can break.
let offers;
let offerBug;
// The secret of the fake server, the webhooks that it received, and the ids of the saved events.
let webhookSecret;
let webhooks;
let savedEvents;
// The locations that the fake server stored, and what a test can break.
let locations;
let locationBug;
// The timeline and the open streams of each order of the fake server, and what a test can break.
let tracked;
let streamBug;
// The questions that the fake server received, and what a test can break in its answers.
let questions;
let supportBug;
// Where the check creates its actors and wants its orders.
let places;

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
  orders = [];
  orderBug = {};
  offers = [];
  offerBug = {};
  places = [];
  webhookSecret = PUBLIC_SECRET;
  webhooks = [];
  savedEvents = new Set();
  locations = [];
  locationBug = {};
  tracked = new WeakMap();
  streamBug = {};
  questions = [];
  supportBug = {};
  server = createServer(async (req, res) => {
    if (req.url.endsWith('/track')) return track(req, res);
    const { status, body, headers } = await answer(req);
    res.writeHead(status, { 'X-Request-Id': REQUEST_ID, ...headers });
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

function answer(req) {
  if (req.url === '/api/auth/me') return me(req);
  if (req.url === '/api/restaurants/restaurant-id/menu') {
    return { status: 200, body: { items: [{ id: 'item-id', price: 99 }] } };
  }
  if (/^\/api\/riders\/[^/]+\/location$/.test(req.url)) return storeLocation(req);
  if (/^\/api\/riders\/[^/]+\/offers/.test(req.url)) return offerFlow(req);
  if (req.url === '/api/eval/actors') return createActors(req);
  if (req.url.startsWith('/api/orders')) return orderFlow(req);
  if (req.url === '/api/payments/webhook') return payOrder(req);
  if (req.url === '/api/support/ask') return answerQuestion(req);
  return responses[req.url] ?? responses.unknown;
}

/** Sends the events of an order like the real server, unless a test sets `streamBug`. */
function track(req, res) {
  assert.equal(userOf(req)?.role, 'customer');
  if (streamBug.refused) return res.writeHead(503).end('{"error":{}}');
  const order = orders.find(({ id }) => id === req.url.split('/')[3]);
  const { events, clients } = tracked.get(order);
  res.writeHead(200, { 'Content-Type': streamBug.contentType ?? 'text/event-stream' });
  res.write(': ping\n\n');
  const lastId = req.headers['last-event-id'];
  const missed = lastId ? events.filter(({ id }) => id > Number(lastId)) : [];
  for (const event of missed) if (streamBug.forgets !== event.name) res.write(textOf(event));
  const { id, status } = order;
  const newest = events.at(-1).id;
  res.write(textOf({ id: newest, type: 'snapshot', data: { id, status } }));
  if (status !== 'DELIVERED') return clients.add(res);
  end(res, newest);
}

const textOf = ({ id, type, data }) =>
  `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

function end(res, id) {
  if (streamBug.missing !== 'end') {
    res.write(textOf({ id, type: 'end', data: { status: 'DELIVERED' } }));
  }
  if (!streamBug.staysOpen) res.end();
}

/** An event of the timeline has a new id. The others repeat the last one. */
function publish(order, type, data, name = data.status ?? type) {
  if (!tracked.has(order)) tracked.set(order, { events: [], clients: new Set() });
  const { events, clients } = tracked.get(order);
  const isInTimeline = ['status', 'dispatch', 'assignment'].includes(type);
  const event = { id: events.length + (isInTimeline ? 1 : 0), type, data, name };
  if (isInTimeline) events.push(event);
  if (streamBug.missing === name) return;
  for (const res of clients) {
    // Like a proxy that passes an event on only when the next one arrives.
    if (streamBug.held === name) res.held = textOf(event);
    else {
      res.write((res.held ?? '') + textOf(event));
      res.held = '';
    }
    if (name === 'DELIVERED') end(res, event.id);
  }
}

const userOf = (req) => users[req.headers.authorization?.replace('Bearer ', '')];

async function createActors(req) {
  places.push((await readJson(req)).near);
  return responses[req.url];
}

/** Lists and accepts offers like the real server, unless a test sets `offerBug`. */
async function offerFlow(req) {
  assert.equal(userOf(req)?.id, 'rider-id');
  const [, , , riderId, , offerId, action] = req.url.split('/');
  assert.equal(riderId, 'rider-id');
  if (!offerId) {
    // The first request always comes before the worker has made the offer.
    const isMade = ++offers.requests > 1;
    const open = isMade ? offers.filter(({ isAccepted }) => !isAccepted) : [];
    const list = open.map(({ offer_id, order_id }) => ({ offer_id, order_id, ...offerBug.list }));
    return { status: 200, body: { offers: list } };
  }
  assert.equal(action, 'accept');
  const offer = offers.find(({ offer_id }) => offer_id === offerId);
  const bug = offer.isAccepted ? offerBug.repeated : offerBug.accepted;
  const order = orders.find(({ id }) => id === offer.order_id);
  if (!offer.isAccepted) {
    order.rider = { id: 'rider-id' };
    publish(order, 'assignment', { rider: { ...order.rider, ...streamBug.rider } });
    // The stored location, which the check must not take for the next one.
    publish(order, 'location', locations.at(-1), 'stored location');
  }
  offer.isAccepted = true;
  return bug ?? { status: 200, body: { ...offer, status: 'ACCEPTED', order } };
}

/** Checks and stores a location like the real server, unless a test sets `locationBug`. */
async function storeLocation(req) {
  const user = userOf(req);
  const { lat, lng } = await readJson(req);
  if (user?.role !== 'rider') return locationBug.customer ?? refusal(403, 'FORBIDDEN');
  if (Math.abs(lat) > 85) {
    const error = { code: 'VALIDATION_FAILED', details: { fields: [{ field: 'lat' }] } };
    return locationBug.latitude ?? { status: 400, body: { error } };
  }
  const id = req.url.split('/')[3];
  if (id !== user.id) return locationBug.otherRider ?? refusal(404, 'NOT_FOUND');
  locations.push({ id, lat, lng });
  const carried = orders.find(({ rider, status }) => rider && status !== 'DELIVERED');
  if (carried) publish(carried, 'location', { lat, lng });
  const body = { accepted: true, online: true, server_time: '2026-12-26T00:00:00.000Z' };
  return { status: locationBug.status ?? 202, body: { ...body, ...locationBug.stored } };
}

/** Creates, reads and changes orders like the real server, unless a test sets `orderBug`. */
async function orderFlow(req) {
  const role = userOf(req)?.role;
  if (req.url === '/api/orders') {
    assert.equal(role, 'customer');
    const key = req.headers['idempotency-key'];
    assert.ok(key);
    const { items, delivery } = await readJson(req);
    places.push(delivery);
    const known = orders.find((order) => order.key === key);
    if (known && !orderBug.ignoresKey) {
      const headers = orderBug.hidesReplay ? {} : { 'Idempotent-Replayed': 'true' };
      return { status: 201, body: known, headers };
    }
    const subtotal = items[0].quantity * (orderBug.price ?? 99);
    const order = {
      id: `order-${orders.length + 1}`,
      status: 'PLACED',
      payment_status: 'PENDING',
      total: subtotal + 28,
      pricing: { subtotal },
      key,
    };
    orders.push(order);
    return { status: 201, body: order };
  }

  const order = orders.find(({ id }) => id === req.url.split('/')[3]);
  if (req.method === 'GET') {
    const bugs = {
      PLACED: orderBug.read,
      ACCEPTED: orderBug.readPaid,
      READY: offerBug.readAssigned,
      DELIVERED: offerBug.readDelivered,
    };
    return { status: 200, body: { ...order, ...bugs[order.status] } };
  }
  const { status } = await readJson(req);
  if (status === 'ACCEPTED') {
    assert.equal(role, 'restaurant');
    return orderBug.accept ?? { status: 409, body: { error: { code: 'PAYMENT_REQUIRED' } } };
  }
  if (status !== 'CANCELLED') return deliveryStep(order, status, role);
  assert.equal(role, 'customer');
  if (!orderBug.staysPlaced) Object.assign(order, { status, cancelled_by: role });
  if (!orderBug.keepsMoney) order.payment_status = 'REFUND_PENDING';
  return { status: 200, body: order };
}

/** READY by the restaurant, PICKED_UP and DELIVERED by the rider. */
function deliveryStep(order, status, role) {
  const [from, by] = {
    READY: ['ACCEPTED', 'restaurant'],
    PICKED_UP: ['READY', 'rider'],
    DELIVERED: ['PICKED_UP', 'rider'],
  }[status];
  assert.deepEqual([order.status, role], [from, by]);
  if (offerBug.refused === status) return refusal(409, 'INVALID_TRANSITION');
  if (offerBug.ignored !== status) {
    order.status = status;
    publish(order, 'status', { status });
  }
  if (status === 'READY') {
    offers.push({ offer_id: `offer-of-${order.id}`, order_id: order.id });
    offers.requests = 0;
    publish(order, 'dispatch', { dispatch_status: 'OFFERED' });
  }
  return { status: 200, body: order };
}

/** Answers about the newest order like the real server, unless a test sets `supportBug`. */
async function answerQuestion(req) {
  assert.equal(userOf(req)?.role, 'customer');
  questions.push(await readJson(req));
  const { id, status } = orders.at(-1);
  if (supportBug.refused === status) return refusal(503, 'SERVICE_UNAVAILABLE');
  const body = {
    answer: `Your order is ${status}.`,
    order_id: id,
    status,
    mode: 'fallback',
    fallback_reason: 'NO_API_KEY',
  };
  return { status: 200, body: { ...body, ...supportBug.always, ...supportBug[status] } };
}

const refusal = (status, code) => ({ status, body: { error: { code } } });

/** Checks and processes a webhook like the real server, unless a test sets `orderBug`. */
async function payOrder(req) {
  const header = req.headers['x-signature'];
  const text = await readText(req);
  webhooks.push({ header, text });
  const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header);
  assert.ok(Math.abs(Date.now() / 1000 - Number(t)) < 30);
  const { id, data } = JSON.parse(text);
  if (v1 !== createHmac('sha256', webhookSecret).update(`${t}.${text}`).digest('hex')) {
    if (orderBug.savesForged) savedEvents.add(id);
    return orderBug.forged ?? refusal(400, 'INVALID_SIGNATURE');
  }
  if (savedEvents.has(id)) return orderBug.repeated ?? refusal(409, 'DUPLICATE_EVENT');
  savedEvents.add(id);
  const order = orders.find((candidate) => candidate.id === data.order_id);
  Object.assign(order, { status: 'ACCEPTED', payment_status: 'SUCCEEDED' });
  publish(order, 'status', { status: 'ACCEPTED' });
  return { status: 200, body: { received: true, result: 'processed', ...orderBug.payment } };
}

async function readText(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  return text;
}

const readJson = async (req) => JSON.parse(await readText(req));

function me(req) {
  const user = userOf(req);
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

const smoke = (...args) => smokeWithSecret(undefined, ...args);

/** Not spawnSync: it would block this process, and the server above could not answer. */
function smokeWithSecret(secret, ...args) {
  const env = { ...process.env, WEBHOOK_SECRET: secret };
  if (secret === undefined) delete env.WEBHOOK_SECRET;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { env });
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
  const usedPlaces = [];
  for (const argument of [url, `${url}/`]) {
    orders = [];
    offers = [];
    places = [];
    locations = [];
    const result = await smoke(argument);
    assert.equal(result.status, 0, result.output);
    assert.equal(result.ok, 9);
    // One place for everything: the actors, the first locations and all orders, one of them repeated.
    const [{ lat, lng }] = places;
    assert.deepEqual(places, Array(4).fill({ lat, lng }));
    const [moved] = locations.splice(2);
    assert.deepEqual(locations, Array(2).fill({ id: 'rider-id', lat, lng }));
    assert.ok(moved.lat > lat && moved.lng === lng, 'the rider did not move');
    assert.ok(lat >= -10 && lat <= 0 && lng >= -30 && lng <= -20, `wrong place ${lat}, ${lng}`);
    usedPlaces.push(`${lat}, ${lng}`);
    assert.deepEqual(
      orders.map(({ status, payment_status }) => [status, payment_status]),
      [
        ['CANCELLED', 'REFUND_PENDING'],
        ['DELIVERED', 'SUCCEEDED'],
      ],
    );
  }
  assert.notEqual(usedPlaces[0], usedPlaces[1]);
});

test('sends a forged webhook, then the same event as a payment twice', async () => {
  const result = await smoke(url);
  assert.equal(result.status, 0, result.output);
  const [forged, paid, repeated] = webhooks;
  // The last one pays the order that is delivered.
  assert.equal(webhooks.length, 4);
  assert.equal(forged.text, paid.text);
  assert.notEqual(forged.header, paid.header);
  assert.deepEqual(repeated, paid);

  const { id, ...event } = JSON.parse(paid.text);
  assert.match(id, /^evt_smoke_[0-9a-f-]{36}$/);
  assert.deepEqual(event, {
    type: 'payment.succeeded',
    data: { order_id: orders[0].id, amount: orders[0].total },
  });
});

test('uses WEBHOOK_SECRET unless it is empty, and never prints it', async () => {
  for (const [secret, used] of [
    ['private-secret', 'private-secret'],
    ['', PUBLIC_SECRET],
  ]) {
    orders = [];
    offers = [];
    webhookSecret = used;
    const right = await smokeWithSecret(secret, url);
    assert.equal(right.status, 0, right.output);

    orders = [];
    offers = [];
    webhookSecret = 'another-secret';
    const wrong = await smokeWithSecret(secret, url);
    assert.equal(wrong.status, 1);
    assert.match(wrong.output, /Pay the order: .*got 400: .*INVALID_SIGNATURE/);
    assert.ok(!(right.output + wrong.output).includes(used));
  }
});

test('fails when a store is down, and still runs the other checks', async () => {
  responses['/health/ready'] = { status: 503, body: { error: { code: 'SERVICE_UNAVAILABLE' } } };
  const result = await smoke(url);
  assert.equal(result.status, 1);
  assert.match(result.output, /FAILED {2}\/health\/ready/);
  assert.match(result.output, /got 503: .*SERVICE_UNAVAILABLE/);
  assert.equal(result.ok, 8);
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
  assert.match(result.output, /No rider to send a location/);
  assert.match(result.output, /No actors to order with/);
  assert.match(result.output, /No rider to deliver an order/);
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

test('fails when a part of the order flow is wrong, and names the part', async () => {
  const error = { code: 'INVALID_TRANSITION' };
  // The delivery also creates and pays an order, so two of the mistakes break both checks.
  for (const [bug, problem, ok = 8] of [
    [{ price: 98 }, /Create an order: the subtotal does not match the menu/, 7],
    [{ ignoresKey: true }, /Repeat with the same key: a second order was created/],
    [{ hidesReplay: true }, /Repeat with the same key: wrong Idempotent-Replayed header/],
    [{ read: { id: 'another-id' } }, /Read the order: .*another-id/s],
    [{ read: { status: 'ACCEPTED' } }, /Read the order: .*ACCEPTED/s],
    [{ accept: { status: 200, body: {} } }, /Accept without a payment: .*got 200/],
    [{ accept: { status: 409, body: { error } } }, /Accept without a payment: .*INVALID_TRANS/s],
    [{ forged: { status: 200, body: {} } }, /Send a forged webhook: .*got 200/],
    [{ forged: refusal(400, 'SIGNATURE_EXPIRED') }, /Send a forged webhook: .*SIGNATURE_EXP/s],
    [{ savesForged: true }, /Pay the order: .*got 409: .*DUPLICATE_EVENT/],
    [{ payment: { result: 'ignored' } }, /Pay the order: .*ignored/s, 7],
    [{ readPaid: { status: 'PLACED' } }, /Read the paid order: wrong status/],
    [{ readPaid: { payment_status: 'PENDING' } }, /Read the paid order: wrong payment_status/],
    [{ repeated: { status: 200, body: {} } }, /Repeat the webhook: .*got 200/],
    [{ repeated: refusal(409, 'INVALID_TRANSITION') }, /Repeat the webhook: .*INVALID_TRANS/s],
    [{ staysPlaced: true }, /Cancel the order: wrong status/],
    [{ keepsMoney: true }, /Cancel the order: wrong payment_status/],
  ]) {
    orders = [];
    offers = [];
    orderBug = bug;
    const result = await smoke(url);
    assert.equal(result.status, 1);
    assert.match(result.output, problem);
    assert.equal(result.ok, ok);
  }
});

test('fails when a part of the delivery is wrong, and names the part', async () => {
  const accepted = (changes) => ({
    status: 200,
    body: { order_id: 'order-2', status: 'ACCEPTED', ...changes },
  });
  for (const [bug, problem] of [
    [{ refused: 'READY' }, /Change the status to READY: .*got 409/],
    [{ ignored: 'READY' }, /Change the status to READY: wrong status/],
    // This one takes the full 10 seconds.
    [{ list: { order_id: 'another-order' } }, /Wait for the offer: no offer within 10 s/],
    [{ list: { offer_id: undefined } }, /Wait for the offer: the offer has no offer_id/],
    [{ accepted: refusal(409, 'OFFER_EXPIRED') }, /Accept the offer: .*OFFER_EXPIRED/s],
    [{ accepted: accepted({ order_id: 'order-1' }) }, /Accept the offer: wrong order_id/],
    [{ accepted: accepted({ status: 'PENDING' }) }, /Accept the offer: wrong status/],
    [{ repeated: refusal(409, 'OFFER_NOT_PENDING') }, /offer again: .*OFFER_NOT_PENDING/s],
    [{ repeated: accepted({ order_id: 'order-1' }) }, /offer again: wrong order_id/],
    [{ readAssigned: { status: 'ACCEPTED' } }, /Read the assigned order: wrong status/],
    [{ readAssigned: { rider: null } }, /Read the assigned order: wrong rider/],
    [{ readAssigned: { rider: { id: 'another-id' } } }, /Read the assigned order: wrong rider/],
    [{ refused: 'PICKED_UP' }, /Change the status to PICKED_UP: .*got 409/],
    [{ ignored: 'PICKED_UP' }, /Change the status to PICKED_UP: wrong status/],
    [{ refused: 'DELIVERED' }, /Change the status to DELIVERED: .*got 409/],
    [{ ignored: 'DELIVERED' }, /Change the status to DELIVERED: wrong status/],
    [{ readDelivered: { status: 'PICKED_UP' } }, /Read the delivered order: wrong status/],
    [{ readDelivered: { rider: null } }, /Read the delivered order: wrong rider/],
  ]) {
    orders = [];
    offers = [];
    offerBug = bug;
    const result = await smoke(url);
    assert.equal(result.status, 1);
    assert.match(result.output, problem);
    assert.equal(result.ok, 8);
  }
});

test('asks about the order twice, and prints who wrote the answers', async () => {
  for (const [bug, printed] of [
    [{}, 'fallback (NO_API_KEY)'],
    [{ always: { fallback_reason: 'LLM_ERROR' } }, 'fallback (LLM_ERROR)'],
    [{ always: { mode: 'llm', fallback_reason: null } }, 'llm'],
  ]) {
    orders = [];
    offers = [];
    questions = [];
    supportBug = bug;
    const result = await smoke(url);
    assert.equal(result.status, 0, result.output);
    const question = 'Where is my order?';
    assert.deepEqual(questions, [{ question }, { question, order_id: 'order-2' }]);
    for (const status of ['PICKED_UP', 'DELIVERED']) {
      assert.ok(result.output.includes(`info    AI support, ${status}: ${printed}\n`));
    }
    assert.ok(!result.output.includes('Your order is'));
  }
});

test('fails when an answer of the AI support is wrong, and names the part', async () => {
  for (const [bug, problem] of [
    [{ PICKED_UP: { status: 'DELIVERED' } }, /Ask about .* PICKED_UP: wrong status/],
    [{ DELIVERED: { status: 'PICKED_UP' } }, /Ask about .* DELIVERED: wrong status/],
    [{ PICKED_UP: { answer: '' } }, /Ask about .* PICKED_UP: the answer is empty/],
    [{ DELIVERED: { answer: '  ' } }, /Ask about .* DELIVERED: the answer is empty/],
    [{ PICKED_UP: { answer: undefined } }, /Ask about .* PICKED_UP: the answer is empty/],
    [{ PICKED_UP: { order_id: 'order-1' } }, /Ask about .* PICKED_UP: wrong order_id/],
    [{ refused: 'DELIVERED' }, /Ask about .* DELIVERED: .*got 503/],
  ]) {
    orders = [];
    offers = [];
    supportBug = bug;
    const result = await smoke(url);
    assert.equal(result.status, 1);
    assert.match(result.output, problem);
    assert.equal(result.ok, 8);
  }
});

test('fails when the stream of the delivery is wrong, and names the part', async () => {
  // Each missing event takes the full 5 seconds.
  for (const [bug, problem] of [
    [{ refused: true }, /Open the stream: .*got 503/],
    [{ contentType: 'text/html' }, /Open the stream: wrong Content-Type: text\/html/],
    [{ missing: 'assignment' }, /Wait for the event assignment .*: nothing within 5 s/],
    [{ missing: 'location' }, /Wait for the event location .*: nothing within 5 s/],
    [{ held: 'PICKED_UP' }, /Wait for the event status .*PICKED_UP.*: nothing within 5 s/],
    [{ rider: { id: 'another-id' } }, /The event assignment has the wrong rider/],
    [{ missing: 'end' }, /Wait for the event end .*: the stream has ended/],
    [{ staysOpen: true }, /Wait for the end of the stream: nothing within 5 s/],
    [{ forgets: 'PICKED_UP' }, /Connect again: .*PICKED_UP.*: got status .*DELIVERED/],
  ]) {
    orders = [];
    offers = [];
    streamBug = bug;
    const result = await smoke(url);
    assert.equal(result.status, 1);
    assert.match(result.output, problem);
    assert.equal(result.ok, 8);
  }
});

test('fails when a part of the location check is wrong, and names the part', async () => {
  const accepted = { status: 202, body: { accepted: true, online: true } };
  const unnamed = { code: 'VALIDATION_FAILED', details: { fields: [{ field: 'lng' }] } };
  // The delivery also sends a location, so the first mistake breaks both checks.
  for (const [bug, problem, ok = 8] of [
    [{ status: 200 }, /Send a location: .*got 200/, 7],
    [{ stored: { accepted: false } }, /Send a location: wrong accepted/],
    [{ stored: { online: false } }, /Send a location: wrong online/],
    [{ stored: { server_time: undefined } }, /Send a location: server_time is not a time/],
    [{ stored: { server_time: 'now' } }, /Send a location: server_time is not a time/],
    [{ latitude: accepted }, /Send a latitude of 91: .*got 202/],
    [{ latitude: refusal(400, 'INVALID_SIGNATURE') }, /Send a latitude of 91: .*INVALID_SIG/s],
    [{ latitude: { status: 400, body: { error: unnamed } } }, /latitude of 91: .*not name lat/],
    [{ otherRider: accepted }, /Send the location of another rider: .*got 202/],
    [{ otherRider: refusal(404, 'ROUTE_NOT_FOUND') }, /of another rider: .*ROUTE_NOT_FOUND/s],
    [{ customer: accepted }, /Send a location as a customer: .*got 202/],
    [{ customer: refusal(403, 'NOT_FOUND') }, /Send a location as a customer: .*NOT_FOUND/s],
  ]) {
    orders = [];
    offers = [];
    locationBug = bug;
    const result = await smoke(url);
    assert.equal(result.status, 1);
    assert.match(result.output, problem);
    assert.equal(result.ok, ok);
  }
});

test('never prints a token', async () => {
  const actors = responses['/api/eval/actors'];
  actors.status = 200;
  const evalHook = await smoke(url);
  actors.status = 201;
  orderBug.accept = { status: 200, body: { token: 'eyJ.owner' } };
  const orderCheck = await smoke(url);
  for (const { status, output } of [evalHook, orderCheck]) {
    assert.equal(status, 1);
    assert.match(output, /got 200: .*\[token\]/);
    assert.doesNotMatch(output, /eyJ/);
  }
});

test('fails with the reason when nothing answers', async () => {
  await stopServer();
  const result = await smoke(url);
  assert.equal(result.status, 1);
  assert.equal(result.failed, 9);
  assert.match(result.output, /No answer: ECONNREFUSED/);
});

test('explains its usage when the URL is missing or invalid', async () => {
  for (const args of [[], ['example.com'], ['ftp://example.com']]) {
    const result = await smoke(...args);
    assert.equal(result.status, 1);
    assert.match(result.output, /Usage:/);
  }
});
