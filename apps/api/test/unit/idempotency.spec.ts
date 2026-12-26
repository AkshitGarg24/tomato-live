import 'reflect-metadata';
import { requestHash } from '../../src/modules/orders/idempotency';
import { parseNewOrder } from '../../src/modules/orders/new-order.dto';

const RESTAURANT = '0b8f7c1e-2f64-4c58-9d0e-6a1b2c3d4e5f';
const ITEM = '7d3a9b52-81c4-4e0f-a6b7-1c2d3e4f5a6b';
const LINE = { menu_item_id: ITEM, quantity: 1 };
const TEA = { name: 'Tea', price: 20, quantity: 2 };
const ORDER = {
  restaurant_id: RESTAURANT,
  items: [LINE, TEA],
  delivery: { lat: 12.97, lng: 77.59, address: 'Gate 2' },
  notes: 'No onions',
};
const TOTAL = { restaurant_id: RESTAURANT, total: 250 };

const hashOf = async (body: unknown) => requestHash(await parseNewOrder(body));

describe('requestHash', () => {
  it('is a SHA-256', async () => {
    expect(await hashOf(ORDER)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('does not depend on the order of the fields in the class', async () => {
    const order = await parseNewOrder(ORDER);
    const reversed = Object.fromEntries(Object.entries(order).reverse()) as typeof order;

    expect(Object.keys(reversed)).not.toEqual(Object.keys(order));
    expect(requestHash(reversed)).toBe(requestHash(order));
  });

  it.each([
    {
      difference: 'another order of the fields',
      body: {
        notes: 'No onions',
        delivery: { address: 'Gate 2', lng: 77.59, lat: 12.97 },
        items: [
          { quantity: 1, menu_item_id: ITEM },
          { quantity: 2, price: 20, name: 'Tea' },
        ],
        restaurant_id: RESTAURANT,
      },
    },
    { difference: 'qty', body: { ...ORDER, items: [LINE, { name: 'Tea', price: 20, qty: 2 }] } },
    { difference: 'no quantity', body: { ...ORDER, items: [{ menu_item_id: ITEM }, TEA] } },
    {
      difference: 'unknown fields',
      body: { ...ORDER, coupon: 'FREE', items: [{ ...LINE, size: 'L' }, TEA] },
    },
    {
      difference: 'a price next to a menu item',
      body: { ...ORDER, items: [{ ...LINE, name: 'Dosa', price: 1 }, TEA] },
    },
    {
      difference: 'ids in capital letters',
      body: {
        ...ORDER,
        restaurant_id: RESTAURANT.toUpperCase(),
        items: [{ ...LINE, menu_item_id: ITEM.toUpperCase() }, TEA],
      },
    },
    {
      difference: 'spaces around texts',
      body: {
        ...ORDER,
        items: [LINE, { ...TEA, name: ' Tea ' }],
        delivery: { ...ORDER.delivery, address: ' Gate 2 ' },
        notes: ' No onions ',
      },
    },
    {
      difference: 'dropoff',
      body: { ...ORDER, delivery: undefined, dropoff: ORDER.delivery },
    },
    { difference: 'a total that is not used', body: { ...ORDER, total: 5 } },
  ])('is the same with $difference', async ({ body }) => {
    expect(await hashOf(body)).toBe(await hashOf(ORDER));
  });

  it.each([
    { difference: 'amount', body: { restaurant_id: RESTAURANT, amount: 250 } },
    { difference: 'blank notes', body: { ...TOTAL, notes: ' ' } },
    { difference: 'an empty location', body: { ...TOTAL, delivery: {} } },
  ])('is the same with $difference for a total', async ({ body }) => {
    expect(await hashOf(body)).toBe(await hashOf(TOTAL));
  });

  it.each([
    { difference: 'quantity', body: { ...ORDER, items: [{ ...LINE, quantity: 2 }, TEA] } },
    { difference: 'order of the items', body: { ...ORDER, items: [TEA, LINE] } },
    {
      difference: 'address',
      body: { ...ORDER, delivery: { ...ORDER.delivery, address: 'Gate 3' } },
    },
    { difference: 'position', body: { ...ORDER, delivery: { ...ORDER.delivery, lat: 12.98 } } },
    { difference: 'location, now missing', body: { ...ORDER, delivery: undefined } },
    { difference: 'notes', body: { ...ORDER, notes: 'No salt' } },
    { difference: 'restaurant', body: { ...ORDER, restaurant_id: ITEM } },
    { difference: 'total instead of items', body: { ...ORDER, items: [], total: 250 } },
  ])('changes with another $difference', async ({ body }) => {
    expect(await hashOf(body)).not.toBe(await hashOf(ORDER));
  });
});
