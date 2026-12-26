import type { Role } from '../../src/common/auth/auth-user';
import { OrderStatus } from '../../src/modules/orders/orders.dto';
import {
  Actor,
  allowedFrom,
  checkTransition,
  mayRequest,
} from '../../src/modules/orders/transitions';

const STATUSES: OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
];

// Written by hand from master plan §9.3 and §9.4, not derived from the code.
// ok: allowed, same: unchanged, 403: role refused, inv: INVALID_TRANSITION, pay: PAYMENT_REQUIRED,
// late: CANCELLATION_NOT_ALLOWED. One row per current status, one column per requested status.
const EXPECTED: Record<Role, Record<OrderStatus, string>> = {
  //            PLACED ACCEPTED READY PICKED_UP DELIVERED CANCELLED
  customer: {
    PLACED: '   inv    403      403   403       403       ok',
    ACCEPTED: ' inv    403      403   403       403       ok',
    READY: '    inv    403      403   403       403       late',
    PICKED_UP: 'inv    403      403   403       403       late',
    DELIVERED: 'inv    403      403   403       403       inv',
    CANCELLED: 'inv    403      403   403       403       same',
  },
  restaurant: {
    PLACED: '   inv    pay      inv   403       403       ok',
    ACCEPTED: ' inv    same     ok    403       403       ok',
    READY: '    inv    inv      same  403       403       late',
    PICKED_UP: 'inv    inv      inv   403       403       late',
    DELIVERED: 'inv    inv      inv   403       403       inv',
    CANCELLED: 'inv    inv      inv   403       403       same',
  },
  rider: {
    PLACED: '   inv    403      403   inv       inv       403',
    ACCEPTED: ' inv    403      403   inv       inv       403',
    READY: '    inv    403      403   ok        inv       403',
    PICKED_UP: 'inv    403      403   same      ok        403',
    DELIVERED: 'inv    403      403   inv       same      403',
    CANCELLED: 'inv    403      403   inv       inv       403',
  },
  admin: {
    PLACED: '   inv    pay      inv   inv       inv       ok',
    ACCEPTED: ' inv    same     ok    inv       inv       ok',
    READY: '    inv    inv      same  ok        inv       ok',
    PICKED_UP: 'inv    inv      inv   same      ok        ok',
    DELIVERED: 'inv    inv      inv   inv       same      inv',
    CANCELLED: 'inv    inv      inv   inv       inv       same',
  },
};

const SHORT = {
  OK: 'ok',
  UNCHANGED: 'same',
  INVALID_TRANSITION: 'inv',
  PAYMENT_REQUIRED: 'pay',
  CANCELLATION_NOT_ALLOWED: 'late',
};

const ROLES = Object.keys(EXPECTED) as Role[];
const cases = ROLES.flatMap((role) =>
  STATUSES.flatMap((from) => {
    const results = EXPECTED[role][from].trim().split(/\s+/);
    return STATUSES.map((to, column) => ({ role, from, to, expected: results[column] }));
  }),
);

it('covers every combination', () => {
  expect(cases).toHaveLength(144);
});

it.each(cases)('$role: $from → $to is $expected', ({ role, from, to, expected }) => {
  const result = mayRequest(role, to) ? SHORT[checkTransition(from, to, role)] : '403';

  expect(result).toBe(expected);
});

describe('allowedFrom', () => {
  it.each<[Actor, OrderStatus[][]]>([
    // One list per current status, in the order of STATUSES.
    ['customer', [['CANCELLED'], ['CANCELLED'], [], [], [], []]],
    ['restaurant', [['CANCELLED'], ['READY', 'CANCELLED'], [], [], [], []]],
    ['rider', [[], [], ['PICKED_UP'], ['DELIVERED'], [], []]],
    [
      'admin',
      [
        ['CANCELLED'],
        ['READY', 'CANCELLED'],
        ['PICKED_UP', 'CANCELLED'],
        ['DELIVERED', 'CANCELLED'],
        [],
        [],
      ],
    ],
    ['system', [['ACCEPTED', 'CANCELLED'], [], ['CANCELLED'], [], [], []]],
  ])('lists what the %s can do in each status', (actor, expected) => {
    expect(STATUSES.map((from) => allowedFrom(from, actor))).toEqual(expected);
  });
});
