import { OrderRows, toOrderDto } from '../../src/modules/orders/to-order-dto';

const CREATED_AT = new Date('2026-12-21T08:30:00Z');
const at = (minutes: number) => new Date(CREATED_AT.getTime() + minutes * 60_000);

// The drop-off is the restaurant, so the first ETA is 15 + 2 + 5 = 22 minutes. Promised: 27.
const ORDER: OrderRows['order'] = {
  id: 'order-1',
  customerId: 'customer-1',
  restaurantId: 'restaurant-1',
  riderId: null,
  status: 'PLACED',
  paymentStatus: 'PENDING',
  dispatchStatus: 'NOT_STARTED',
  subtotalPaise: 39_850,
  deliveryFeePaise: 2_000,
  totalPaise: 41_850,
  currency: 'INR',
  pickupLat: 12.97,
  pickupLng: 77.59,
  dropoffLat: 12.97,
  dropoffLng: 77.59,
  dropoffAddress: '12 Main St',
  notes: null,
  promisedDeliveryAt: at(27),
  delayReason: null,
  dispatchAttempts: 0,
  cancelReason: null,
  cancelledBy: null,
  createdAt: CREATED_AT,
  acceptedAt: null,
  readyAt: null,
  assignedAt: null,
  pickedUpAt: null,
  deliveredAt: null,
  cancelledAt: null,
  updatedAt: CREATED_AT,
};

const dtoAt = (
  minutes: number,
  order: Partial<OrderRows['order']> = {},
  rows: Partial<OrderRows> = {},
  position?: Parameters<typeof toOrderDto>[2],
) =>
  toOrderDto(
    {
      order: { ...ORDER, ...order },
      restaurantName: 'Dosa House',
      avgPrepMinutes: 15,
      riderName: order.riderId ? 'Asha' : null,
      riderVehicle: order.riderId ? 'bike' : null,
      items: [],
      events: [],
      ...rows,
    },
    at(minutes),
    position,
  );

const riderId = 'rider-1';

describe('eta', () => {
  it.each([
    ['PLACED', null, 22],
    ['ACCEPTED', at(0), 12],
    ['READY', at(0), 7],
  ] as const)('of a %s order without a rider', (status, acceptedAt, minutes) => {
    expect(dtoAt(10, { status, acceptedAt }).eta).toEqual({
      eta_at: at(10 + minutes).toISOString(),
      eta_seconds: minutes * 60,
      stage: 'BEFORE_ASSIGNMENT',
    });
  });

  // The drop-off is the restaurant. A typical ride to it takes 5 minutes, and 2 are over.
  it.each([
    ['READY', 'TO_RESTAURANT', { assignedAt: at(8) }, 3 * 60 + 120],
    ['PICKED_UP', 'TO_CUSTOMER', { pickedUpAt: at(8) }, 120],
  ] as const)(
    'of a %s order with a rider is in the stage %s',
    (status, stage, times, withoutPosition) => {
      const order = { status, riderId, ...times };
      const position = { lat: 12.97, lng: 77.59, speed: null };

      expect(dtoAt(10, order).eta).toMatchObject({ eta_seconds: withoutPosition, stage });
      expect(dtoAt(10, order, {}, position).eta).toEqual({
        eta_at: at(12).toISOString(),
        eta_seconds: 120,
        stage,
      });
    },
  );

  it.each([{ status: 'DELIVERED', riderId, deliveredAt: at(5) }, { status: 'CANCELLED' }] as const)(
    'is null for %j',
    (order) => {
      expect(dtoAt(10, order).eta).toBeNull();
    },
  );
});

describe('is_late', () => {
  it.each([
    ['a new order', 0, {}, false],
    ['an order unpaid for exactly 5 minutes', 5, {}, false],
    ['an order unpaid for 6 minutes', 6, {}, true],
    ['an order paid after 6 minutes', 6, { status: 'ACCEPTED', acceptedAt: at(6) }, true],
    // Two minutes for the door.
    ['a rider who arrives in time', 25, { status: 'PICKED_UP', riderId }, false],
    ['a rider who arrives after the promise', 26, { status: 'PICKED_UP', riderId }, true],
    // Another five for the ride to the restaurant.
    ['an assigned rider who arrives in time', 20, { status: 'READY', riderId }, false],
    ['an assigned rider who arrives too late', 21, { status: 'READY', riderId }, true],
    [
      'a delivery in time, read later',
      60,
      { status: 'DELIVERED', riderId, deliveredAt: at(27) },
      false,
    ],
    ['a late delivery', 60, { status: 'DELIVERED', riderId, deliveredAt: at(28) }, true],
    ['a cancelled order', 60, { status: 'CANCELLED' }, false],
  ] as const)('%s', (_name, minutes, order, expected) => {
    expect(dtoAt(minutes, order).is_late).toBe(expected);
  });
});

describe('delay_reason', () => {
  const delayReason = 'KITCHEN_DELAY';

  it.each([
    ['an active order that is late', 26, { status: 'PICKED_UP', riderId }, delayReason],
    ['an active order that is on time again', 25, { status: 'PICKED_UP', riderId }, null],
    ['a late delivery', 60, { status: 'DELIVERED', riderId, deliveredAt: at(28) }, delayReason],
    ['a cancelled order', 60, { status: 'CANCELLED' }, null],
  ] as const)('of %s', (_name, minutes, order, expected) => {
    expect(dtoAt(minutes, { ...order, delayReason }).delay_reason).toBe(expected);
  });
});

it('shows money in rupees and the position with its address', () => {
  const items = [
    { menuItemId: 'item-1', name: 'Dosa', quantity: 2, unitPricePaise: 19_900 },
    { menuItemId: null, name: 'Bag', quantity: 1, unitPricePaise: 50 },
  ];

  expect(dtoAt(0, {}, { items })).toMatchObject({
    total: 418.5,
    pricing: { subtotal: 398.5, delivery_fee: 20, total: 418.5 },
    items: [
      { menu_item_id: 'item-1', name: 'Dosa', quantity: 2, unit_price: 199 },
      { menu_item_id: null, name: 'Bag', quantity: 1, unit_price: 0.5 },
    ],
    pickup: { lat: 12.97, lng: 77.59 },
    dropoff: { lat: 12.97, lng: 77.59, address: '12 Main St' },
    rider: null,
  });
});

it('shows the rider', () => {
  expect(dtoAt(0, { status: 'READY', riderId })).toMatchObject({
    rider_id: riderId,
    rider: { id: riderId, name: 'Asha', vehicle: 'bike' },
  });
});

it('shows the new status only in entries of status changes', () => {
  const events = [
    { id: 1, type: 'ORDER_PLACED', payload: {}, createdAt: at(0) },
    {
      id: 2,
      type: 'STATUS_CHANGED',
      payload: { from: 'PLACED', to: 'ACCEPTED' },
      createdAt: at(1),
    },
  ];

  expect(dtoAt(2, {}, { events }).timeline).toEqual([
    { type: 'ORDER_PLACED', at: at(0).toISOString() },
    { type: 'STATUS_CHANGED', status: 'ACCEPTED', at: at(1).toISOString() },
  ]);
});
