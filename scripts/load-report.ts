// The calculations of the load test and its report. Pure functions, tested by load-report.test.mjs.
import type { RequestGroup } from './load-client.ts';

export interface TimelineEntry {
  type: string;
  status?: string;
  at: string;
}

export interface FinalOrder {
  id: string;
  /** Missing if the order could not be read. */
  status?: string;
  rider_id?: string | null;
  timeline?: TimelineEntry[];
}

/** One change of what a rider carries, in the order in which the script saw it. */
export interface LoadChange {
  riderId: string;
  change: 1 | -1;
}

export interface Result {
  name: string;
  ok: boolean;
  detail: string;
}

export interface Row {
  name: string;
  /** Missing for a number that is only shown. */
  target?: string;
  value: string;
  ok?: boolean;
}

export interface Report {
  url: string;
  startedAt: string;
  setup: string;
  checks: Result[];
  numbers: Row[];
  groups: Map<string, RequestGroup>;
  chaos: Record<string, number>;
  /** Missing if the audit was skipped. */
  audit?: { ok: boolean; checks: { name: string; violations: number }[] };
  warnings: string[];
}

export const NOT_MEASURED = 'not measured';

/** The smallest value that at least this percentage of all values do not exceed. */
export function percentile(values: number[], percent: number): number | undefined {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((percent / 100) * sorted.length) - 1)];
}

export interface DispatchTimes {
  /** From READY to the first offer. */
  firstOfferMs?: number;
  /** From READY to the assignment, without the time in which a rider had an open offer. */
  assignMs?: number;
  /** At some moment, no rider was free. */
  hasWaited: boolean;
}

/** All times are those of the database, so the clock of this computer does not matter. */
export function dispatchTimes(timeline: TimelineEntry[]): DispatchTimes {
  const times: DispatchTimes = { hasWaited: false };
  let readyAt: number | undefined;
  let offeredAt: number | undefined;
  let openMs = 0;
  for (const { type, status, at } of timeline) {
    const time = Date.parse(at);
    if (type === 'STATUS_CHANGED' && status === 'READY') readyAt = time;
    if (type === 'DISPATCH_NO_RIDER') times.hasWaited = true;
    if (readyAt === undefined) continue;
    if (type === 'OFFER_CREATED') {
      offeredAt = time;
      times.firstOfferMs ??= time - readyAt;
    }
    if (['OFFER_DECLINED', 'OFFER_EXPIRED', 'RIDER_ASSIGNED'].includes(type)) {
      if (offeredAt !== undefined) openMs += time - offeredAt;
      offeredAt = undefined;
    }
    if (type === 'RIDER_ASSIGNED') times.assignMs = time - readyAt - openMs;
  }
  return times;
}

/** At most one rider got a 200 for each order, and the order has this rider. */
export function checkAssignments(orders: FinalOrder[], accepts: Map<string, Set<string>>): Result {
  const wrong = orders.filter(({ id, rider_id }) => {
    const winners = [...(accepts.get(id) ?? [])];
    return winners.length > 1 || (winners.length === 1 && winners[0] !== rider_id);
  });
  return {
    name: 'No order has two riders',
    ok: wrong.length === 0,
    detail: `${accepts.size} orders accepted, ${wrong.length} wrong`,
  };
}

/** Nobody carried too much at any moment. */
export function checkLoads(changes: LoadChange[], capacity: number): Result {
  const loads = new Map<string, number>();
  const tooFull = new Set<string>();
  let highest = 0;
  for (const { riderId, change } of changes) {
    const load = (loads.get(riderId) ?? 0) + change;
    loads.set(riderId, load);
    highest = Math.max(highest, load);
    if (load > capacity) tooFull.add(riderId);
  }
  return {
    name: 'No rider carries too many orders',
    ok: tooFull.size === 0,
    detail: `at most ${highest} at once, capacity ${capacity}`,
  };
}

/** Every order was created, and is delivered, has a rider or waits for one. */
export function checkLost(orders: FinalOrder[], wanted: number): Result {
  const delivered = orders.filter(({ status }) => status === 'DELIVERED').length;
  const active = orders.filter(({ status }) => status === 'READY' || status === 'PICKED_UP');
  const assigned = active.filter(({ rider_id }) => rider_id).length;
  const lost = wanted - delivered - active.length;
  return {
    name: 'No order is lost',
    ok: lost === 0,
    detail:
      `${delivered} delivered, ${assigned} with a rider, ` +
      `${active.length - assigned} waiting for a rider, ${lost} lost`,
  };
}

export interface PingCounts {
  total: number;
  /** Answered within 50 ms. */
  fast: number;
}

/** The accepted locations in the text of /metrics. */
export function pingCounts(metrics: string): PingCounts {
  const labels = ['method="POST"', 'route="/api/riders/:id/location"', 'status="202"'];
  const valueOf = (name: string, more: string[] = []) => {
    const line = metrics
      .split('\n')
      .find((line) => line.startsWith(`${name}{`) && [...labels, ...more].every(isIn(line)));
    return line ? Number(line.slice(line.lastIndexOf(' ') + 1)) : 0;
  };
  return {
    total: valueOf('http_request_duration_seconds_count'),
    fast: valueOf('http_request_duration_seconds_bucket', ['le="0.05"']),
  };
}

const isIn = (line: string) => (part: string) => line.includes(part);

/**
 * The percentage of locations that the server answered within 50 ms during the run. Undefined if the
 * counters do not contain all of ours: the server has restarted, or another process answered.
 */
export function fastPings(before: PingCounts, after: PingCounts, sent: number): number | undefined {
  const total = after.total - before.total;
  if (sent === 0 || total < sent) return undefined;
  return ((after.fast - before.fast) / total) * 100;
}

/** A p95 with its target. A number without values is never good. */
export function p95Row(name: string, values: number[], limitMs: number): Row {
  const p95 = percentile(values, 95);
  return {
    name,
    target: `< ${limitMs} ms`,
    value: p95 === undefined ? NOT_MEASURED : `${Math.round(p95)} ms (${values.length} values)`,
    ok: p95 !== undefined && p95 < limitMs,
  };
}

/** The same without a target. */
export function shownRow(name: string, values: number[]): Row {
  const [p50, p95] = [percentile(values, 50), percentile(values, 95)];
  const value =
    p50 === undefined || p95 === undefined
      ? 'no values'
      : `p50 ${Math.round(p50)} ms, p95 ${Math.round(p95)} ms (${values.length} values)`;
  return { name, value };
}

export const countStatuses = (
  groups: Map<string, RequestGroup>,
  matches: (status: string) => boolean,
) =>
  [...groups.values()]
    .flatMap(({ statuses }) => [...statuses])
    .reduce((sum, [status, count]) => (matches(status) ? sum + count : sum), 0);

/** Whether all checks, all targets and the audit passed. A skipped audit is no failure. */
export const isPassed = ({ checks, numbers, audit }: Report) =>
  checks.every(({ ok }) => ok) && numbers.every(({ ok }) => ok !== false) && audit?.ok !== false;

export function toMarkdown(report: Report): string {
  const { url, startedAt, setup, checks, numbers, groups, chaos, audit, warnings } = report;
  const mark = (ok?: boolean) => (ok === undefined ? '' : ok ? 'passed' : '**FAILED**');
  const requests = [...groups].map(([name, { durationsMs, statuses }]) => [
    name,
    String(durationsMs.length),
    `${Math.round(percentile(durationsMs, 50)!)} ms`,
    `${Math.round(percentile(durationsMs, 95)!)} ms`,
    [...statuses].map(([status, count]) => `${status}: ${count}`).join(', '),
  ]);
  return [
    `**${isPassed(report) ? 'Passed' : 'FAILED'}** · ${startedAt} · <${url}>`,
    setup,
    ...warnings.map((warning) => `**Warning:** ${warning}`),
    '### Checks from the outside',
    table(
      ['Check', 'Result', 'Detail'],
      checks.map(({ name, ok, detail }) => [name, mark(ok), detail]),
    ),
    '### Measured numbers',
    table(
      ['Number', 'Target', 'Measured', 'Result'],
      numbers.map(({ name, target, value, ok }) => [name, target ?? '–', value, mark(ok)]),
    ),
    '### Audit of the database',
    audit
      ? table(
          ['Check', 'Violations'],
          audit.checks.map(({ name, violations }) => [`\`${name}\``, String(violations)]),
        )
      : 'The audit was skipped.',
    '### Disturbances',
    table(
      ['What', 'Times'],
      Object.entries(chaos).map(([name, count]) => [name, String(count)]),
    ),
    '### Requests',
    'The times are those of the computer that ran the script, so they include the network.',
    table(['Request', 'Number', 'p50', 'p95', 'Statuses'], requests),
  ].join('\n\n');
}

const table = (head: string[], rows: string[][]) =>
  [head, head.map(() => '---'), ...rows].map((cells) => `| ${cells.join(' | ')} |`).join('\n');
