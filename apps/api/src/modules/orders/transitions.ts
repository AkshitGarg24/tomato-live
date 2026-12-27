import type { Role } from '../../common/auth/auth-user';
import type { OrderStatus } from './orders.dto';

/** Who changes an order. The system does it after a payment, or when nobody pays or no rider is found. */
export type Actor = Role | 'system';

/** Every legal change and who may do it (§9.3). The only description of the state machine. */
const TRANSITIONS: Record<OrderStatus, Partial<Record<OrderStatus, Actor[]>>> = {
  PLACED: {
    ACCEPTED: ['system'],
    CANCELLED: ['customer', 'restaurant', 'admin', 'system'],
  },
  ACCEPTED: {
    READY: ['restaurant', 'admin'],
    CANCELLED: ['customer', 'restaurant', 'admin'],
  },
  READY: {
    PICKED_UP: ['rider', 'admin'],
    CANCELLED: ['admin', 'system'],
  },
  PICKED_UP: {
    DELIVERED: ['rider', 'admin'],
    CANCELLED: ['admin'],
  },
  DELIVERED: {},
  CANCELLED: {},
};

/** An order in one of them has not ended. */
export const ACTIVE_STATUSES = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP'] as const;

/** Whether this role may request the status at all. If not, it gets a 403 for every order. */
export function mayRequest(role: Role, to: OrderStatus): boolean {
  // No transition leads to PLACED, so everyone gets the 409 of an illegal change.
  if (to === 'PLACED') return true;
  // Only a payment accepts an order. These two may still ask: 200 after the payment, 409 before (§9.2).
  if (to === 'ACCEPTED') return role === 'restaurant' || role === 'admin';
  return Object.values(TRANSITIONS).some((next) => next[to]?.includes(role));
}

/** What this role, or the system, can do with an order in this status. */
export function allowedFrom(from: OrderStatus, actor: Actor): OrderStatus[] {
  const next = Object.entries(TRANSITIONS[from]) as [OrderStatus, Actor[]][];
  return next.filter(([, actors]) => actors.includes(actor)).map(([to]) => to);
}

export type TransitionResult =
  'OK' | 'UNCHANGED' | 'INVALID_TRANSITION' | 'PAYMENT_REQUIRED' | 'CANCELLATION_NOT_ALLOWED';

/** Checks a request of a role that may request this status. */
export function checkTransition(from: OrderStatus, to: OrderStatus, role: Role): TransitionResult {
  if (to === 'PLACED') return 'INVALID_TRANSITION';
  if (from === to) return 'UNCHANGED';
  if (from === 'PLACED' && to === 'ACCEPTED') return 'PAYMENT_REQUIRED';

  const actors = TRANSITIONS[from][to];
  if (!actors) return 'INVALID_TRANSITION';
  if (actors.includes(role)) return 'OK';
  // Only the right to cancel ends earlier for some roles (§9.4).
  return to === 'CANCELLED' ? 'CANCELLATION_NOT_ALLOWED' : 'INVALID_TRANSITION';
}
