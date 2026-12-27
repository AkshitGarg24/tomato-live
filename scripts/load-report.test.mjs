import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkAssignments,
  checkLoads,
  checkLost,
  dispatchTimes,
  fastPings,
  isPassed,
  NOT_MEASURED,
  p95Row,
  percentile,
  pingCounts,
  toMarkdown,
} from './load-report.ts';

/** Entries at these seconds. */
const timelineOf = (...entries) =>
  entries.map(([seconds, type, status]) => ({
    type,
    status,
    at: new Date(seconds * 1_000).toISOString(),
  }));

const READY = [10, 'STATUS_CHANGED', 'READY'];

test('percentile() returns a value of the list', () => {
  assert.equal(percentile([], 95), undefined);
  assert.equal(percentile([7], 95), 7);
  assert.equal(percentile([9, 1], 50), 1);
  assert.equal(percentile([9, 1], 95), 9);
  const hundred = Array.from({ length: 100 }, (_, index) => 100 - index);
  assert.equal(percentile(hundred, 95), 95);
});

test('dispatchTimes() leaves out the time in which a rider decides', () => {
  const timeline = timelineOf(
    [5, 'STATUS_CHANGED', 'ACCEPTED'],
    READY,
    [10.5, 'OFFER_CREATED'],
    [13, 'RIDER_ASSIGNED'],
    [20, 'STATUS_CHANGED', 'PICKED_UP'],
  );
  assert.deepEqual(dispatchTimes(timeline), {
    hasWaited: false,
    firstOfferMs: 500,
    assignMs: 500,
  });
});

test('dispatchTimes() adds the gaps between several offers', () => {
  const timeline = timelineOf(
    READY,
    [11, 'OFFER_CREATED'],
    [41, 'OFFER_EXPIRED'],
    [41.25, 'OFFER_CREATED'],
    [42, 'OFFER_DECLINED'],
    [42.25, 'OFFER_CREATED'],
    [45, 'RIDER_ASSIGNED'],
  );
  assert.deepEqual(dispatchTimes(timeline), {
    hasWaited: false,
    firstOfferMs: 1_000,
    assignMs: 1_500,
  });
});

test('dispatchTimes() marks an order that waited, also if nobody took it', () => {
  assert.deepEqual(dispatchTimes(timelineOf(READY, [10.1, 'DISPATCH_NO_RIDER'])), {
    hasWaited: true,
  });
});

test('checkAssignments() finds two winners, and an order with another rider', () => {
  const orders = [
    { id: 'a', rider_id: 'r1' },
    { id: 'b', rider_id: null },
  ];
  assert.equal(checkAssignments(orders, new Map([['a', new Set(['r1'])]])).ok, true);
  assert.equal(checkAssignments(orders, new Map([['a', new Set(['r1', 'r2'])]])).ok, false);
  assert.equal(checkAssignments(orders, new Map([['b', new Set(['r1'])]])).ok, false);
});

test('checkLoads() finds a third order at the same time', () => {
  const take = { riderId: 'r1', change: 1 };
  const deliver = { riderId: 'r1', change: -1 };
  assert.equal(checkLoads([take, take, deliver, take], 2).ok, true);
  assert.equal(checkLoads([take, take, { riderId: 'r2', change: 1 }], 2).ok, true);
  assert.equal(checkLoads([take, take, take, deliver], 2).ok, false);
});

test('checkLost() finds orders that are missing, unreadable or stuck', () => {
  const good = [
    { id: 'a', status: 'DELIVERED', rider_id: 'r1' },
    { id: 'b', status: 'READY', rider_id: null },
    { id: 'c', status: 'PICKED_UP', rider_id: 'r1' },
  ];
  const { ok, detail } = checkLost(good, 3);
  assert.equal(ok, true);
  assert.equal(detail, '1 delivered, 1 with a rider, 1 waiting for a rider, 0 lost');
  assert.equal(checkLost(good, 4).ok, false);
  assert.equal(checkLost([...good, { id: 'd' }], 4).ok, false);
  assert.equal(checkLost([...good, { id: 'd', status: 'ACCEPTED' }], 4).ok, false);
});

test('pingCounts() reads only accepted locations', () => {
  const line = (name, labels, value) => `http_request_duration_seconds_${name}{${labels}} ${value}`;
  const location = 'method="POST",route="/api/riders/:id/location"';
  const metrics = [
    line('bucket', `le="0.025",${location},status="202"`, 90),
    line('bucket', `le="0.05",${location},status="202"`, 95),
    line('count', `${location},status="400"`, 7),
    line('count', `${location},status="202"`, 100),
    line('count', 'method="GET",route="/api/orders/:id",status="202"', 3),
  ].join('\n');
  assert.deepEqual(pingCounts(metrics), { total: 100, fast: 95 });
  assert.deepEqual(pingCounts(''), { total: 0, fast: 0 });
});

test('fastPings() uses only the time of the run', () => {
  const before = { total: 100, fast: 10 };
  assert.equal(fastPings(before, { total: 200, fast: 106 }, 100), 96);
  // A restart, then another process with a part of the requests.
  assert.equal(fastPings(before, { total: 50, fast: 50 }, 50), undefined);
  assert.equal(fastPings(before, { total: 150, fast: 60 }, 100), undefined);
  assert.equal(fastPings(before, before, 0), undefined);
});

test('a number without values fails, and so does the report', () => {
  const missing = p95Row('Number', [], 500);
  assert.equal(missing.value, NOT_MEASURED);
  assert.equal(missing.ok, false);
  assert.equal(p95Row('Number', [499], 500).ok, true);
  assert.equal(p95Row('Number', [500], 500).ok, false);

  const report = {
    url: 'http://localhost',
    startedAt: 'now',
    setup: 'small',
    checks: [{ name: 'Check', ok: true, detail: '0' }],
    numbers: [p95Row('Number', [499], 500), { name: 'Shown', value: '1' }],
    groups: new Map([['ping', { durationsMs: [3], statuses: new Map([['202', 1]]) }]]),
    chaos: {},
    warnings: [],
  };
  assert.equal(isPassed(report), true);
  assert.match(toMarkdown(report), /The audit was skipped/);
  assert.equal(isPassed({ ...report, numbers: [missing] }), false);
  assert.equal(isPassed({ ...report, checks: [{ ok: false }] }), false);
  const audit = { ok: false, checks: [{ name: 'no_late_accept', violations: 2 }] };
  assert.equal(isPassed({ ...report, audit }), false);
  assert.match(toMarkdown({ ...report, audit }), /`no_late_accept` \| 2/);
});
