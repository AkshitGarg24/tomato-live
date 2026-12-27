// Plays the scenario of the judges against a running server: 100 riders and 300 orders in 2 minutes,
// with disturbances. Then checks that no order has two riders and no rider has too many orders.
// Every run leaves its users and orders in the database.
// Usage: npm run eval-scenario -- <URL> [options], see USAGE. Needs ADMIN_EMAIL and ADMIN_PASSWORD.
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { LoadClient, reasonOf, type StreamEvent } from './load-client.ts';
import {
  checkAssignments,
  checkLoads,
  checkLost,
  countStatuses,
  dispatchTimes,
  fastPings,
  type FinalOrder,
  isPassed,
  type LoadChange,
  NOT_MEASURED,
  p95Row,
  pingCounts,
  type Report,
  type Row,
  shownRow,
  toMarkdown,
} from './load-report.ts';

const USAGE = `Usage: npm run eval-scenario -- <URL> [options]
  --riders 100 --orders 300 --seconds 120   the size of the run
  --near <lat>,<lng>   the centre of the city, by default a random place in the Atlantic
  --no-delivery        riders keep their orders, so that the capacity runs out
  --skip-audit         without ADMIN_EMAIL and ADMIN_PASSWORD
  --report <file>      also writes the result to this file, as Markdown`;

const RESTAURANTS = 20;
const MAX_CUSTOMERS = 100;
const CAPACITY = 2;
const PING_INTERVAL_MS = 5_000;
const POLL_INTERVAL_MS = 1_000;
const STREAMS = 50;
// Faster than a real ride, so that riders become free again during the run.
const RIDE_MS = [10_000, 30_000] as const;
const DRAIN_LIMIT_MS = 180_000;
const DRAIN_WITHOUT_DELIVERY_MS = 60_000;

const SILENT_RIDERS = 5;
const SILENT_AFTER_MS = 30_000;
// The server allows 60 s. The rest is for an offer made just before, and for our own requests.
const OFFLINE_AFTER_MS = 65_000;
const REJECTED_WEBHOOKS = 10;
const STALE_SECONDS = 600;
const SLOW_LOOP_MS = 100;

interface Input {
  url: string;
  riders: number;
  orders: number;
  seconds: number;
  near: Position;
  delivers: boolean;
  audits: boolean;
  report?: string;
}

interface Position {
  lat: number;
  lng: number;
}

interface Actor {
  id: string;
  token: string;
}

interface Offer {
  offer_id: string;
  order_id: string;
  expires_in_seconds: number;
  pickup: Position;
  dropoff: Position;
}

interface ErrorBody {
  error?: { code: string };
}

/** Throws an error with a clear message if an argument is missing or wrong. */
function readInput(): Input {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      riders: { type: 'string', default: '100' },
      orders: { type: 'string', default: '300' },
      seconds: { type: 'string', default: '120' },
      near: { type: 'string' },
      'no-delivery': { type: 'boolean', default: false },
      'skip-audit': { type: 'boolean', default: false },
      report: { type: 'string' },
    },
  });
  const [text = ''] = positionals;
  const url = positionals.length === 1 && URL.canParse(text) ? new URL(text) : undefined;
  if (!url || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Exactly one URL is needed, such as https://example.com');
  }
  const whole = (name: 'riders' | 'orders' | 'seconds', max: number) => {
    const value = Number(values[name]);
    if (Number.isInteger(value) && value >= 1 && value <= max) return value;
    throw new Error(`--${name} must be a whole number from 1 to ${max}`);
  };
  return {
    url: url.origin,
    riders: whole('riders', 500),
    orders: whole('orders', 5_000),
    seconds: whole('seconds', 3_600),
    near: values.near === undefined ? randomPlace() : parsePlace(values.near),
    delivers: !values['no-delivery'],
    audits: !values['skip-audit'],
    report: values.report,
  };
}

function parsePlace(text: string): Position {
  const [lat = NaN, lng = NaN, ...others] = text.split(',').map(Number);
  if (others.length > 0 || !(Math.abs(lat) <= 85) || !(Math.abs(lng) <= 180)) {
    throw new Error('--near must be a latitude and a longitude, such as 28.6139,77.2090');
  }
  return { lat, lng };
}

/** Another place in every run, so that waiting orders of one run never reach the riders of the next. */
const randomPlace = () => rounded({ lat: between(-10, 0), lng: between(-30, -20) });

const between = (from: number, to: number) => from + Math.random() * (to - from);
const happens = (share: number) => Math.random() < share;

/** With 6 decimals, which is about 10 cm. */
const rounded = ({ lat, lng }: Position) => ({
  lat: Number(lat.toFixed(6)),
  lng: Number(lng.toFixed(6)),
});

/** Everything that the riders and customers of one run share. */
class Scenario {
  readonly accepts = new Map<string, Set<string>>();
  readonly loads: LoadChange[] = [];
  readonly orders: { id: string; customer: Actor }[] = [];
  readonly delivered = new Set<string>();
  readonly eventDelaysMs: number[] = [];
  /** When a location was sent. Every location is a different place. */
  readonly pings = new Map<string, number>();
  readonly acceptedAt = new Map<string, number>();
  readonly chaos = {
    'Order created twice with the same key': 0,
    'Payment sent twice': 0,
    'Forged payment': 0,
    'Stale payment': 0,
    'Accept sent 5 times at once': 0,
    'Offer declined': 0,
    'Offer ignored': 0,
    'Offer accepted too late': 0,
    'Rider silent for more than 65 s': 0,
  };
  isOver = false;
  readonly client: LoadClient;
  readonly input: Input;

  constructor(client: LoadClient, input: Input) {
    this.client = client;
    this.input = input;
  }

  /** Repeats the work until the run is over. */
  async repeat(intervalMs: number, work: () => Promise<void>): Promise<void> {
    while (!this.isOver) {
      const startedAt = performance.now();
      await work();
      await sleep(Math.max(0, startedAt + intervalMs - performance.now()));
    }
  }
}

class Rider {
  private readonly scenario: Scenario;
  private readonly actor: Actor;
  private readonly seen = new Set<string>();
  private readonly startedAt = performance.now();
  private readonly becomesSilent: boolean;
  /** The current ride. A rider who waits has the same start and end. */
  private ride: { from: Position; to: Position; startedAt: number; endsAt: number };
  /** Orders are delivered one after the other. */
  private work: Promise<void> = Promise.resolve();
  private openRides = 0;
  private lastPingAt = 0;
  private isSilent = false;
  private isNoted = false;

  constructor(scenario: Scenario, actor: Actor, becomesSilent: boolean) {
    this.scenario = scenario;
    this.actor = actor;
    this.becomesSilent = becomesSilent;
    const { lat, lng } = scenario.input.near;
    // About 1.5 km in each direction.
    const place = { lat: lat + between(-0.013, 0.013), lng: lng + between(-0.013, 0.013) };
    this.ride = { from: place, to: place, startedAt: 0, endsAt: 0 };
  }

  async start(): Promise<void> {
    await this.ping();
    await Promise.all([this.pingAgain(), this.poll()]);
  }

  private get isRetired(): boolean {
    return this.becomesSilent && performance.now() - this.startedAt > SILENT_AFTER_MS;
  }

  private async pingAgain(): Promise<void> {
    // Not all riders at the same moment.
    await sleep(between(0, PING_INTERVAL_MS));
    await this.scenario.repeat(PING_INTERVAL_MS, async () => {
      if (this.isRetired && this.openRides === 0) this.isSilent = true;
      if (!this.isSilent) await this.ping();
    });
  }

  private async ping(): Promise<void> {
    const { client, pings } = this.scenario;
    const { from, to, startedAt, endsAt } = this.ride;
    this.lastPingAt = performance.now();
    const share =
      endsAt > this.lastPingAt ? (this.lastPingAt - startedAt) / (endsAt - startedAt) : 1;
    // Also a rider who stands still moves by about a metre, so that every location is different.
    const place = rounded({
      lat: from.lat + (to.lat - from.lat) * share + between(-0.00001, 0.00001),
      lng: from.lng + (to.lng - from.lng) * share + between(-0.00001, 0.00001),
    });
    pings.set(keyOf(place), this.lastPingAt);
    const { id, token } = this.actor;
    await client.send('location', `/api/riders/${id}/location`, {
      token,
      json: place,
      expected: [202],
    });
  }

  private async poll(): Promise<void> {
    await sleep(between(0, POLL_INTERVAL_MS));
    const { client, chaos } = this.scenario;
    const { id, token } = this.actor;
    await this.scenario.repeat(POLL_INTERVAL_MS, async () => {
      const { json } = await client.send<{ offers?: Offer[] }>(
        'read offers',
        `/api/riders/${id}/offers`,
        { token },
      );
      const isOffline = this.isSilent && performance.now() - this.lastPingAt > OFFLINE_AFTER_MS;
      if (isOffline && !this.isNoted) {
        this.isNoted = true;
        chaos['Rider silent for more than 65 s']++;
      }
      for (const offer of json.offers ?? []) {
        if (this.seen.has(offer.offer_id)) continue;
        this.seen.add(offer.offer_id);
        if (isOffline) client.note(`read offers: a silent rider got the offer ${offer.offer_id}`);
        else void this.answer(offer);
      }
    });
  }

  private async answer(offer: Offer): Promise<void> {
    const { chaos } = this.scenario;
    const endsAt = performance.now() + offer.expires_in_seconds * 1_000;
    const choice = Math.random();
    if (this.isRetired || choice < 0.1) {
      chaos['Offer ignored']++;
    } else if (choice < 0.15) {
      await this.send(offer, 'decline', [200]);
      chaos['Offer declined']++;
    } else if (choice < 0.18) {
      await sleep(endsAt + 1_000 - performance.now());
      if (this.scenario.isOver) return;
      const { json } = await this.send(offer, 'accept', [409]);
      this.expectCode('late accept', json, 'OFFER_EXPIRED');
      chaos['Offer accepted too late']++;
    } else {
      await sleep(between(100, 1_000));
      await this.accept(offer, endsAt);
    }
  }

  private async accept(offer: Offer, endsAt: number): Promise<void> {
    const { accepts, acceptedAt, chaos, loads } = this.scenario;
    // Seen in its last moments, an offer can end while the accept is on its way.
    const expected = endsAt - performance.now() < 2_000 ? [200, 409] : [200];
    const repeats = happens(0.1) ? 5 : 1;
    if (repeats > 1) chaos['Accept sent 5 times at once']++;
    const answers = await Promise.all(
      Array.from({ length: repeats }, () => this.send(offer, 'accept', expected)),
    );
    if (!answers.some(({ status }) => status === 200)) return;

    const winners = accepts.get(offer.order_id) ?? new Set();
    accepts.set(offer.order_id, winners.add(this.actor.id));
    acceptedAt.set(offer.order_id, performance.now());
    loads.push({ riderId: this.actor.id, change: 1 });
    if (!this.scenario.input.delivers) return;
    this.openRides++;
    this.work = this.work.then(() => this.deliver(offer));
  }

  private async deliver({ order_id: orderId, pickup, dropoff }: Offer): Promise<void> {
    const { delivered, loads } = this.scenario;
    const rideMs = between(...RIDE_MS) / 2;
    await this.rideTo(pickup, rideMs);
    await this.setStatus(orderId, 'PICKED_UP');
    await this.rideTo(dropoff, rideMs);
    // Before the request: the server can offer the free place before we have its answer.
    loads.push({ riderId: this.actor.id, change: -1 });
    if ((await this.setStatus(orderId, 'DELIVERED')).status === 200) delivered.add(orderId);
    this.openRides--;
  }

  private async rideTo({ lat, lng }: Position, durationMs: number): Promise<void> {
    const startedAt = performance.now();
    this.ride = { from: this.ride.to, to: { lat, lng }, startedAt, endsAt: startedAt + durationMs };
    await sleep(durationMs);
  }

  private setStatus(orderId: string, status: string) {
    const { token } = this.actor;
    return this.scenario.client.send(status, `/api/orders/${orderId}/status`, {
      token,
      json: { status },
    });
  }

  private send({ offer_id: offerId }: Offer, action: 'accept' | 'decline', expected: number[]) {
    const { id, token } = this.actor;
    const path = `/api/riders/${id}/offers/${offerId}/${action}`;
    return this.scenario.client.send<ErrorBody>(action, path, { token, json: {}, expected });
  }

  private expectCode(name: string, { error }: ErrorBody, code: string): void {
    if (error?.code !== code) this.scenario.client.note(`${name}: ${error?.code}, not ${code}`);
  }
}

const keyOf = ({ lat, lng }: Position) => `${lat},${lng}`;

/** Creates and pays one order, and marks it as READY. */
async function placeOrder(
  scenario: Scenario,
  customer: Actor,
  restaurant: Actor & { menuItemId: string },
  hasStream: boolean,
): Promise<void> {
  const { client, chaos, orders } = scenario;
  const isRepeated = happens(0.05);
  if (isRepeated) chaos['Order created twice with the same key']++;
  const request = {
    token: customer.token,
    headers: { 'Idempotency-Key': randomUUID() },
    json: {
      restaurant_id: restaurant.id,
      items: [{ menu_item_id: restaurant.menuItemId, quantity: 1 }],
    },
    expected: [201],
  };
  const answers = await Promise.all(
    Array.from({ length: isRepeated ? 2 : 1 }, () =>
      client.send<{ id?: string; total?: number }>('create order', '/api/orders', request),
    ),
  );
  const { id, total } = answers[0]!.json;
  if (!id) return;
  if (answers.some(({ json }) => json.id !== id)) client.note('create order: two orders, one key');
  orders.push({ id, customer });

  const payment = paymentOf(id, total);
  await client.pay(payment, [200]);
  if (happens(0.05)) {
    chaos['Payment sent twice']++;
    await expectRejection(client, client.pay(payment, [409]), 'DUPLICATE_EVENT');
  }
  if (hasStream) {
    await client.openStream(`/api/orders/${id}/track`, customer.token, (event) =>
      measureEvent(scenario, id, event),
    );
  }
  await client.send('READY', `/api/orders/${id}/status`, {
    token: restaurant.token,
    json: { status: 'READY' },
  });
}

const paymentOf = (orderId: string, amount = 100) => ({
  id: `evt_load_${randomUUID()}`,
  type: 'payment.succeeded',
  data: { order_id: orderId, amount },
});

async function expectRejection(
  client: LoadClient,
  answer: Promise<{ json: ErrorBody }>,
  code: string,
): Promise<void> {
  const { error } = (await answer).json;
  if (error?.code !== code) client.note(`webhook: ${error?.code}, not ${code}`);
}

/** How long a location took from the rider to the customer. */
function measureEvent(scenario: Scenario, orderId: string, { type, data }: StreamEvent): void {
  if (type !== 'location') return;
  const { acceptedAt, eventDelaysMs, pings } = scenario;
  const key = keyOf(data as unknown as Position);
  const sentAt = pings.get(key);
  // The stream first shows where the rider was before the accept. That location is old.
  if (sentAt === undefined || !(sentAt > (acceptedAt.get(orderId) ?? Infinity))) return;
  eventDelaysMs.push(performance.now() - sentAt);
}

/** Spread over the run. Each one is for an order that exists, so only the signature is wrong. */
async function sendRejectedPayments(scenario: Scenario): Promise<void> {
  const { client, chaos, orders, input } = scenario;
  for (let count = 0; count < REJECTED_WEBHOOKS; count++) {
    await sleep((input.seconds * 1_000) / (REJECTED_WEBHOOKS + 1));
    const payment = paymentOf(orders.at(-1)?.id ?? randomUUID());
    const forged = client.pay(payment, [400], { secret: 'wrong' });
    const stale = client.pay(payment, [400], { age: STALE_SECONDS });
    await expectRejection(client, forged, 'INVALID_SIGNATURE');
    await expectRejection(client, stale, 'SIGNATURE_EXPIRED');
    chaos['Forged payment']++;
    chaos['Stale payment']++;
  }
}

/** Throws if the setup fails, because then there is nothing to measure. */
async function need<T>(answer: Promise<{ status: number; json: T }>, what: string): Promise<T> {
  const { status, json } = await answer;
  if (status >= 200 && status < 300) return json;
  throw new Error(`${what} failed: ${status || 'no answer'} ${JSON.stringify(json)}`);
}

interface Audit {
  ok: boolean;
  checks: { name: string; violations: number }[];
}

type RunAudit = () => Promise<Audit>;

/** Logs in and runs the audit once, so that a wrong password is found before the run. */
async function prepareAudit(client: LoadClient): Promise<RunAudit> {
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
  if (!email || !password) {
    throw new Error('ADMIN_EMAIL and ADMIN_PASSWORD are not set. Without them, use --skip-audit');
  }
  const login = client.send<{ token: string }>('login', '/api/auth/login', {
    json: { email, password },
  });
  const { token } = await need(login, 'The login of the admin');
  const runAudit = () =>
    need(client.send<Audit>('audit', '/api/admin/audit', { token }), 'The audit');
  if (!(await runAudit()).ok) console.warn('The audit already fails before the run.');
  return runAudit;
}

async function readPings(client: LoadClient) {
  const token = process.env.METRICS_TOKEN;
  // Not with the client, which reads only JSON.
  const response = await fetch(`${client.baseUrl}/metrics`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw new Error(`/metrics answered ${response.status}. Set METRICS_TOKEN?`);
  return pingCounts(await response.text());
}

async function run(input: Input): Promise<Report> {
  const client = new LoadClient(input.url, process.env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test');
  const runAudit = input.audits ? await prepareAudit(client) : undefined;
  const pingsBefore = await readPings(client);
  const startedAt = new Date();

  const { near } = input;
  const actors = await need(
    client.send<Record<'riders' | 'restaurants' | 'customers', Actor[]>>(
      'create actors',
      '/api/eval/actors',
      {
        json: {
          riders: input.riders,
          restaurants: RESTAURANTS,
          customers: Math.min(MAX_CUSTOMERS, input.orders),
          near,
          rider_capacity: CAPACITY,
        },
        expected: [201],
      },
    ),
    'Creating the actors',
  );
  const { token } = actors.customers[0]!;
  const restaurants = await Promise.all(
    actors.restaurants.map(async (restaurant) => {
      const path = `/api/restaurants/${restaurant.id}/menu`;
      const menu = client.send<{ items: { id: string }[] }>('read menu', path, { token });
      return { ...restaurant, menuItemId: (await need(menu, 'Reading a menu')).items[0]!.id };
    }),
  );

  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  const scenario = new Scenario(client, input);
  // A small run keeps enough riders.
  const silent = Math.min(SILENT_RIDERS, Math.floor(input.riders / 10));
  const riders = actors.riders.map((actor, index) => new Rider(scenario, actor, index < silent));
  const riding = Promise.all(riders.map((rider) => rider.start()));
  // Until the first locations have arrived.
  await sleep(1_000);

  console.log(`Running for ${input.seconds} s, then until the orders are delivered`);
  const progress = setInterval(() => {
    const { orders, accepts, delivered } = scenario;
    console.log(`${orders.length} created, ${accepts.size} accepted, ${delivered.size} delivered`);
  }, 10_000);
  const rejected = sendRejectedPayments(scenario);
  const placing: Promise<void>[] = [];
  const firstAt = performance.now();
  for (let index = 0; index < input.orders; index++) {
    const startsAt = firstAt + (index * input.seconds * 1_000) / input.orders;
    await sleep(Math.max(0, startsAt - performance.now()));
    const customer = actors.customers[index % actors.customers.length]!;
    const restaurant = restaurants[index % restaurants.length]!;
    placing.push(placeOrder(scenario, customer, restaurant, index < STREAMS));
  }
  await Promise.all([rejected, ...placing]);

  const drainMs = input.delivers ? DRAIN_LIMIT_MS : DRAIN_WITHOUT_DELIVERY_MS;
  const deadline = performance.now() + drainMs;
  while (performance.now() < deadline && scenario.delivered.size < scenario.orders.length) {
    await sleep(500);
  }
  scenario.isOver = true;
  clearInterval(progress);
  loop.disable();
  await riding;
  client.closeStreams();

  const orders = await readOrders(scenario);
  const pings = client.groups.get('location')?.statuses.get('202') ?? 0;
  const pingShare = fastPings(pingsBefore, await readPings(client), pings);
  const audit = await runAudit?.();

  const count = (matches: (status: string) => boolean) => countStatuses(client.groups, matches);
  const zero = (name: string, value: number) => ({ name, ok: value === 0, detail: String(value) });
  const loopMs = loop.percentile(95) / 1e6;
  return {
    url: input.url,
    startedAt: startedAt.toISOString(),
    setup:
      `${input.riders} riders with a capacity of ${CAPACITY}, ${input.orders} orders in ` +
      `${input.seconds} s, ${input.delivers ? 'delivered after 10 to 30 s' : 'never delivered'}.`,
    checks: [
      checkAssignments(orders, scenario.accepts),
      checkLoads(scenario.loads, CAPACITY),
      checkLost(orders, input.orders),
      zero(
        'No answer 429',
        count((status) => status === '429'),
      ),
      zero(
        'No answer 5xx',
        count((status) => status.startsWith('5')),
      ),
      zero(
        'No request without an answer',
        count((status) => status === 'none'),
      ),
      zero('Nothing unexpected', client.unexpectedCount),
    ],
    numbers: numbersOf(scenario, orders, pingShare),
    groups: client.groups,
    chaos: scenario.chaos,
    audit,
    warnings: [
      ...(loopMs > SLOW_LOOP_MS
        ? [`This computer was slow (${Math.round(loopMs)} ms), so its own times are too long.`]
        : []),
      ...client.unexpected.map((problem) => `unexpected: ${problem}`),
    ],
  };
}

/** 20 at a time. */
async function readOrders({ client, orders }: Scenario): Promise<FinalOrder[]> {
  const results: FinalOrder[] = [];
  const rest = [...orders];
  const read = async () => {
    for (let order = rest.pop(); order; order = rest.pop()) {
      const { id, customer } = order;
      const { token } = customer;
      const { json } = await client.send<FinalOrder>('read order', `/api/orders/${id}`, { token });
      results.push({ ...json, id });
    }
  };
  await Promise.all(Array.from({ length: 20 }, read));
  return results;
}

function numbersOf(scenario: Scenario, orders: FinalOrder[], pingShare?: number): Row[] {
  const times = orders.map(({ timeline = [] }) => dispatchTimes(timeline));
  const direct = times.filter(({ hasWaited }) => !hasWaited);
  const waited = times.filter(({ hasWaited }) => hasWaited);
  const valuesOf = (list: typeof times, name: 'firstOfferMs' | 'assignMs') =>
    list.map((item) => item[name]).filter((value) => value !== undefined);
  return [
    p95Row('READY to the first offer, p95', valuesOf(direct, 'firstOfferMs'), 1_000),
    p95Row(
      'READY to the assignment without the time of the riders, p95',
      valuesOf(direct, 'assignMs'),
      2_000,
    ),
    shownRow('The same for orders that had to wait for a free rider', valuesOf(waited, 'assignMs')),
    {
      name: 'Locations answered by the server within 50 ms',
      target: '≥ 95 %',
      // Rounded down, so that it never looks better than it is.
      value: pingShare === undefined ? NOT_MEASURED : `${Math.floor(pingShare * 10) / 10} %`,
      ok: pingShare !== undefined && pingShare >= 95,
    },
    shownRow(
      'Location as seen by this computer, with the network',
      scenario.client.groups.get('location')?.durationsMs ?? [],
    ),
    p95Row('Location to the customer, with the network, p95', scenario.eventDelaysMs, 500),
  ];
}

let input: Input | undefined;
try {
  input = readInput();
} catch (error) {
  console.error(`${reasonOf(error)}\n\n${USAGE}`);
  process.exitCode = 1;
}

if (input) {
  try {
    const report = await run(input);
    const text = toMarkdown(report);
    console.log(`\n${text}`);
    if (input.report) await writeFile(input.report, `# Load test\n\n${text}\n`);
    if (!isPassed(report)) process.exitCode = 1;
  } catch (error) {
    console.error(`FAILED  ${reasonOf(error)}`);
    process.exitCode = 1;
  }
}
