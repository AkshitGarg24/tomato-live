import { useEffect, useRef, useState } from 'react';

export type OrderStatus = 'PLACED' | 'ACCEPTED' | 'READY' | 'PICKED_UP' | 'DELIVERED' | 'CANCELLED';

export interface Position {
  lat: number;
  lng: number;
}

export interface Order {
  id: string;
  status: OrderStatus;
  total: number;
  dispatch_status: string;
  rider_id: string | null;
  rider: { name: string } | null;
  pickup: Position;
  dropoff: Position;
  eta: { eta_seconds: number } | null;
  is_late: boolean;
  delay_reason: string | null;
  timeline: { type: string; status?: OrderStatus; at: string }[];
  created_at: string;
}

export interface Rider {
  id: string;
  name: string;
  capacity: number;
  active_orders: number;
  lat: number | null;
  lng: number | null;
}

export interface Stats {
  orders_by_status: Record<OrderStatus, number>;
  waiting_orders: number;
  time_to_assign_seconds: { p50: number | null; p95: number | null };
  expired_offers: number;
  riders_online: number | null;
}

export interface Audit {
  ok: boolean;
  checked_at: string;
  checks: { name: string; ok: boolean; violations: number }[];
}

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function call<T>(path: string, token?: string, body?: object): Promise<T> {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as { error?: { message: string } };
  if (!response.ok) {
    throw new ApiError(response.status, json.error?.message ?? `Error ${response.status}`);
  }
  return json as T;
}

/** Reads the path again and again. Keeps the last data after an error. */
export function usePolling<T>(
  path: string,
  token: string,
  intervalMs: number,
  onError: (error: unknown) => void,
): T | undefined {
  const [data, setData] = useState<T>();
  const report = useRef(onError);
  report.current = onError;

  useEffect(() => {
    let timer: number | undefined;
    let isActive = true;
    const read = async () => {
      try {
        const data = await call<T>(path, token);
        if (isActive) setData(data);
      } catch (error) {
        if (isActive) report.current(error);
      }
      // After the answer, so that a slow server does not get more and more requests.
      if (isActive) timer = window.setTimeout(() => void read(), intervalMs);
    };
    void read();
    return () => {
      isActive = false;
      window.clearTimeout(timer);
    };
  }, [path, token, intervalMs]);
  return data;
}
