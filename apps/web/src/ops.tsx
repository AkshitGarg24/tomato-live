import { useMemo, useState } from 'react';
import {
  ApiError,
  type Audit,
  type Order,
  type OrderStatus,
  type Rider,
  type Stats,
  usePolling,
} from './api';
import { STATUS_COLORS } from './colors';
import { LiveMap } from './map';

const FAST_MS = 2_000;
const SLOW_MS = 15_000;
const NO_ORDERS: Order[] = [];
const NO_RIDERS: Rider[] = [];

const words = (code: string) => code.toLowerCase().replaceAll('_', ' ');
const isOpen = ({ status }: Order) => status !== 'DELIVERED' && status !== 'CANCELLED';
const seconds = (value: number | null | undefined) =>
  value === null || value === undefined ? '–' : `${value} s`;

export function Ops({ token, onLogout }: { token: string; onLogout: () => void }) {
  const [problem, setProblem] = useState('');
  const [selectedId, setSelectedId] = useState<string>();
  const onError = (error: unknown) => {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) onLogout();
    else setProblem((error as Error).message);
  };
  const stats = usePolling<Stats>('/api/admin/stats', token, FAST_MS, onError);
  const riders = usePolling<{ data: Rider[] }>(
    '/api/admin/riders?online=true',
    token,
    FAST_MS,
    onError,
  );
  const orders = usePolling<{ data: Order[] }>('/api/orders?limit=100', token, FAST_MS, onError);
  const audit = usePolling<Audit>('/api/admin/audit', token, SLOW_MS, onError);
  const delays = usePolling<{ counts: Record<string, number> }>(
    '/api/admin/delays?limit=1',
    token,
    SLOW_MS,
    onError,
  );

  const list = orders?.data ?? NO_ORDERS;
  const open = useMemo(() => list.filter(isOpen), [list]);
  const selected = list.find(({ id }) => id === selectedId);

  return (
    <div className="flex min-h-screen flex-col lg:h-screen">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-stone-200 bg-white px-4 py-2">
        <h1 className="text-lg font-semibold text-red-700">Tomato Live</h1>
        <AuditBadge audit={audit} />
        <span className="flex-1" />
        <a href="/docs" className="text-sm underline">
          API docs
        </a>
        <button onClick={onLogout} className="text-sm underline">
          Log out
        </button>
      </header>
      {problem && (
        <p role="alert" className="bg-red-100 px-4 py-2 text-sm text-red-900">
          {problem}{' '}
          <button onClick={() => setProblem('')} className="underline">
            Hide
          </button>
        </p>
      )}
      <Numbers stats={stats} />
      <main className="grid min-h-0 flex-1 lg:grid-cols-[1fr_24rem]">
        <section className="relative h-[60vh] lg:h-auto">
          <LiveMap
            riders={riders?.data ?? NO_RIDERS}
            orders={open}
            selected={selected}
            onSelect={setSelectedId}
          />
          <Legend />
        </section>
        <aside className="min-h-0 overflow-y-auto border-l border-stone-200 bg-white">
          {selected ? (
            <Details order={selected} onClose={() => setSelectedId(undefined)} />
          ) : (
            <>
              <Delays counts={delays?.counts} />
              <OrderList orders={list} isLoaded={Boolean(orders)} onSelect={setSelectedId} />
            </>
          )}
        </aside>
      </main>
    </div>
  );
}

function AuditBadge({ audit }: { audit?: Audit }) {
  if (!audit) return <span className="text-sm text-stone-500">Audit is running</span>;
  const failed = audit.checks.filter(({ ok }) => !ok);
  const time = new Date(audit.checked_at).toLocaleTimeString();
  return (
    <span
      title={audit.checks.map(({ name, violations }) => `${words(name)}: ${violations}`).join('\n')}
      className={`rounded-md px-2 py-1 text-sm font-medium ${
        audit.ok ? 'bg-green-100 text-green-900' : 'bg-red-700 text-white'
      }`}
    >
      {audit.ok
        ? `Audit passed: ${audit.checks.length} checks, ${time}`
        : `Audit failed: ${failed.map(({ name }) => words(name)).join(', ')}`}
    </span>
  );
}

function Numbers({ stats }: { stats?: Stats }) {
  const byStatus = stats?.orders_by_status;
  const items: [string, string | number][] = [
    ['Riders online', stats?.riders_online ?? '–'],
    ['Waiting for a rider', stats?.waiting_orders ?? '–'],
    ['On the way', byStatus?.PICKED_UP ?? '–'],
    ['Delivered', byStatus?.DELIVERED ?? '–'],
    ['Cancelled', byStatus?.CANCELLED ?? '–'],
    ['Time to assign, median', seconds(stats?.time_to_assign_seconds.p50)],
    ['Time to assign, p95', seconds(stats?.time_to_assign_seconds.p95)],
    ['Expired offers', stats?.expired_offers ?? '–'],
  ];
  return (
    <dl
      title="Last 24 hours. The time to assign includes the time that riders need to decide."
      className="grid grid-cols-2 gap-px border-b border-stone-200 bg-stone-200 sm:grid-cols-4 xl:grid-cols-8"
    >
      {items.map(([name, value]) => (
        <div key={name} className="bg-white px-4 py-2">
          <dt className="text-xs text-stone-600">{name}</dt>
          <dd className="text-xl font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const LEGEND = [
  ['#16a34a', 'Free rider'],
  ['#d97706', 'Rider with room'],
  ['#dc2626', 'Full rider'],
] as const;

function Legend() {
  return (
    <ul className="absolute bottom-8 left-2 space-y-1 rounded-md bg-white/95 px-3 py-2 text-xs shadow">
      {LEGEND.map(([color, name]) => (
        <li key={name} className="flex items-center gap-2">
          <Dot color={color} />
          {name}
        </li>
      ))}
      <li>Small points: restaurants with open orders</li>
    </ul>
  );
}

const Dot = ({ color }: { color: string }) => (
  <span className="inline-block size-3 shrink-0 rounded-full" style={{ background: color }} />
);

const Status = ({ status }: { status: OrderStatus }) => (
  <span className="flex items-center gap-2">
    <Dot color={STATUS_COLORS[status]} />
    {words(status)}
  </span>
);

function Delays({ counts = {} }: { counts?: Record<string, number> }) {
  const reasons = Object.entries(counts).sort(([, a], [, b]) => b - a);
  if (reasons.length === 0) return null;
  return (
    <section className="border-b border-stone-200 px-4 py-3 text-sm">
      <h2 className="font-semibold">Why orders were late, last 24 hours</h2>
      <ul className="mt-1">
        {reasons.map(([reason, count]) => (
          <li key={reason} className="flex justify-between">
            {words(reason)} <span className="tabular-nums">{count}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface OrderListProps {
  orders: Order[];
  isLoaded: boolean;
  onSelect: (id: string) => void;
}

function OrderList({ orders, isLoaded, onSelect }: OrderListProps) {
  return (
    <section className="py-3 text-sm">
      <h2 className="px-4 font-semibold">Newest orders</h2>
      {isLoaded && orders.length === 0 && <p className="px-4 py-2">No orders yet.</p>}
      <ul className="mt-1">
        {orders.map((order) => (
          <li key={order.id}>
            <button
              onClick={() => onSelect(order.id)}
              className="grid w-full grid-cols-[1fr_auto] gap-x-2 px-4 py-1.5 text-left hover:bg-stone-100"
            >
              <Status status={order.status} />
              <span className="tabular-nums">₹{order.total}</span>
              <span className="text-stone-600">
                {order.rider?.name ?? words(order.dispatch_status)}
                {order.is_late && ', late'}
              </span>
              <span className="text-stone-600">
                {new Date(order.created_at).toLocaleTimeString()}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Details({ order, onClose }: { order: Order; onClose: () => void }) {
  const { timeline, eta, rider, delay_reason: reason } = order;
  const start = Date.parse(order.created_at);
  return (
    <section className="px-4 py-3 text-sm">
      <button onClick={onClose} className="underline">
        Back to all orders
      </button>
      <h2 className="mt-3 text-base font-semibold">
        <Status status={order.status} />
      </h2>
      <p className="mt-1 break-all text-stone-600">{order.id}</p>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-stone-600">Total</dt>
        <dd>₹{order.total}</dd>
        <dt className="text-stone-600">Rider</dt>
        <dd>{rider?.name ?? words(order.dispatch_status)}</dd>
        {eta && (
          <>
            <dt className="text-stone-600">Arrives in</dt>
            <dd>{Math.ceil(eta.eta_seconds / 60)} min</dd>
          </>
        )}
        {reason && (
          <>
            <dt className="text-stone-600">Late because of</dt>
            <dd>{words(reason)}</dd>
          </>
        )}
      </dl>
      <h3 className="mt-4 font-semibold">Timeline</h3>
      <ol className="mt-1">
        {timeline.map(({ type, status, at }, index) => (
          <li key={index} className="grid grid-cols-[4.5rem_1fr] gap-2 py-0.5">
            <span className="tabular-nums text-stone-600">
              +{((Date.parse(at) - start) / 1_000).toFixed(1)} s
            </span>
            {status ? words(status) : words(type)}
          </li>
        ))}
      </ol>
    </section>
  );
}
