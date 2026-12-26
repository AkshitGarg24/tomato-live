import 'reflect-metadata';
import { AppException } from '../../src/common/errors/app.exception';
import {
  DeliveryDto,
  NewOrderDto,
  NewOrderItemDto,
  parseNewOrder,
} from '../../src/modules/orders/new-order.dto';

const RESTAURANT = '0b8f7c1e-2f64-4c58-9d0e-6a1b2c3d4e5f';
const ITEM = '7d3a9b52-81c4-4e0f-a6b7-1c2d3e4f5a6b';
const HERE = { lat: 12.97, lng: 77.59 };
const THERE = { lat: 28.61, lng: 77.2 };
const ORDERED = [{ menu_item_id: ITEM, quantity: 2 }];
const ONE_LINE = { restaurant_id: RESTAURANT, items: ORDERED };

/** The result as plain JSON, so that it can be compared with what a client could have sent. */
async function parse(body: unknown): Promise<unknown> {
  return JSON.parse(JSON.stringify(await parseNewOrder(body)));
}
const parseItems = async (items: unknown, others: object = {}) =>
  (await parseNewOrder({ ...ONE_LINE, items, ...others })).items;
const parseDelivery = async (fields: object) =>
  (await parseNewOrder({ ...ONE_LINE, ...fields })).delivery;

/** The names of the fields with problems, each once. */
async function wrongFields(body: unknown): Promise<string[]> {
  const error: unknown = await parseNewOrder(body).catch((reason: unknown) => reason);
  if (!(error instanceof AppException)) throw new Error('The body was accepted');
  expect(error.code).toBe('VALIDATION_FAILED');
  const fields = error.details.fields as { field: string }[];
  return [...new Set(fields.map(({ field }) => field))];
}
const wrongIn = (changes: object) => wrongFields({ ...ONE_LINE, ...changes });

describe('the canonical body', () => {
  it('is accepted as it is', async () => {
    const body = { ...ONE_LINE, delivery: { ...HERE, address: 'Gate 2' }, notes: 'No onions' };

    expect(await parse(body)).toEqual(body);
  });

  it('becomes instances of the classes', async () => {
    const order = await parseNewOrder({ ...ONE_LINE, delivery: HERE });

    expect(order).toBeInstanceOf(NewOrderDto);
    expect(order.items![0]).toBeInstanceOf(NewOrderItemDto);
    expect(order.delivery).toBeInstanceOf(DeliveryDto);
  });

  it('needs only a restaurant and items', async () => {
    expect(await parse(ONE_LINE)).toEqual({ ...ONE_LINE, notes: null });
  });

  it('loses unknown fields', async () => {
    const body = { ...ONE_LINE, coupon: 'FREE', items: [{ ...ORDERED[0], size: 'L' }] };

    expect(await parse(body)).toEqual({ ...ONE_LINE, notes: null });
  });

  it('has ids in lowercase', async () => {
    const body = {
      restaurant_id: RESTAURANT.toUpperCase(),
      items: [{ menu_item_id: ITEM.toUpperCase(), quantity: 2 }],
    };

    expect(await parse(body)).toEqual({ ...ONE_LINE, notes: null });
  });
});

describe('items', () => {
  it('can be described by name and price', async () => {
    expect(await parseItems([{ name: ' Dosa ', price: 99.5, quantity: 1 }])).toEqual([
      expect.objectContaining({ name: 'Dosa', price: 99.5, quantity: 1 }),
    ]);
  });

  it('can have null as menu_item_id, as in our own order JSON', async () => {
    const [item] = (await parseItems([{ menu_item_id: null, name: 'Dosa', price: 99 }]))!;

    expect(item).toMatchObject({ name: 'Dosa', price: 99 });
  });

  it('take the price from the menu when they have a menu_item_id', async () => {
    const [item] = (await parseItems([{ ...ORDERED[0], name: 'Dosa', price: 1 }]))!;

    expect(item!.menu_item_id).toBe(ITEM);
    expect(item!.name).toBeUndefined();
    expect(item!.price).toBeUndefined();
  });

  it.each([
    [{ quantity: 3 }, 3],
    [{ qty: 3 }, 3],
    [{ quantity: 2, qty: 3 }, 2],
    [{}, 1],
  ])('have a quantity: %j', async (fields, quantity) => {
    const [item] = (await parseItems([{ menu_item_id: ITEM, ...fields }]))!;

    expect(item!.quantity).toBe(quantity);
  });

  it('keep two lines with the same menu item, in their order', async () => {
    const items = await parseItems([
      { menu_item_id: ITEM, quantity: 3 },
      { name: 'Dosa', price: 99 },
      { menu_item_id: ITEM, quantity: 1 },
    ]);

    expect(items!.map(({ quantity }) => quantity)).toEqual([3, 1, 1]);
    expect(items!.map(({ menu_item_id }) => menu_item_id)).toEqual([ITEM, undefined, ITEM]);
  });

  it.each([
    ['1 line', [{ menu_item_id: ITEM, quantity: 1 }]],
    ['50 lines', Array.from({ length: 50 }, () => ORDERED[0])],
    ['quantity 100', [{ menu_item_id: ITEM, quantity: 100 }]],
    ['the lowest price', [{ name: 'D', price: 0.01 }]],
    ['the highest price', [{ name: 'D'.repeat(100), price: 100_000 }]],
  ])('are accepted at the limit: %s', async (_name, items) => {
    expect(await parseItems(items)).toHaveLength(items.length);
  });

  it.each<[string, unknown, string]>([
    ['no items', undefined, 'items'],
    ['null', null, 'items'],
    ['an empty list', [], 'items'],
    ['an empty object', {}, 'items'],
    ['a text', 'dosa', 'items'],
    ['a single item without a list', ORDERED[0], 'items'],
    ['51 lines', Array.from({ length: 51 }, () => ORDERED[0]), 'items'],
    ['an item that is null', [null], 'items[0].menu_item_id'],
    ['an item that is a text', ['dosa'], 'items[0].menu_item_id'],
    ['an item that is a list', [[ORDERED[0]]], 'items[0].menu_item_id'],
    ['an empty item', [ORDERED[0], {}], 'items[1].menu_item_id'],
    ['a menu_item_id that is not an id', [{ menu_item_id: 'dosa' }], 'items[0].menu_item_id'],
    ['a blank menu_item_id', [{ menu_item_id: '' }], 'items[0].menu_item_id'],
    ['only a name', [{ name: 'Dosa' }], 'items[0].price'],
    ['only a price', [{ price: 99 }], 'items[0].name'],
    ['a name of 101 characters', [{ name: 'D'.repeat(101), price: 99 }], 'items[0].name'],
    ['a name with a zero character', [{ name: 'Do\0sa', price: 99 }], 'items[0].name'],
    ['a name with broken Unicode', [{ name: 'Dosa\ud800', price: 99 }], 'items[0].name'],
    ['a price of 0', [{ name: 'Dosa', price: 0 }], 'items[0].price'],
    ['a price above the limit', [{ name: 'Dosa', price: 100_000.01 }], 'items[0].price'],
    ['a price with 3 decimals', [{ name: 'Dosa', price: 1.005 }], 'items[0].price'],
    ['a price as text', [{ name: 'Dosa', price: '99' }], 'items[0].price'],
    ['a quantity of 0', [{ menu_item_id: ITEM, quantity: 0 }], 'items[0].quantity'],
    ['a quantity of 101', [{ menu_item_id: ITEM, quantity: 101 }], 'items[0].quantity'],
    ['a quantity of 1.5', [{ menu_item_id: ITEM, quantity: 1.5 }], 'items[0].quantity'],
    ['a quantity as text', [{ menu_item_id: ITEM, quantity: '2' }], 'items[0].quantity'],
    ['null as quantity', [{ menu_item_id: ITEM, quantity: null }], 'items[0].quantity'],
    ['a wrong qty', [{ menu_item_id: ITEM, qty: 0 }], 'items[0].quantity'],
  ])('are refused: %s', async (_name, items, field) => {
    expect(await wrongIn({ items })).toEqual([field]);
  });
});

describe('a total', () => {
  it.each<[string, object]>([
    ['without items', { total: 250 }],
    ['as "amount"', { amount: 250 }],
    ['with an "amount" too', { total: 250, amount: 1 }],
    ['with null as total', { total: null, amount: 250 }],
    ['with {} as total', { total: {}, amount: 250 }],
    ['with no items in the list', { items: [], total: 250 }],
    ['with null as items', { items: null, total: 250 }],
    ['with {} as items', { items: {}, total: 250 }],
    ['with items that have only names', { items: [{ name: 'Dosa' }], total: 250 }],
    [
      'with one item without a price',
      { items: [{ name: 'Dosa', price: 99 }, { name: 'Idli' }], total: 250 },
    ],
    ['with items that are texts', { items: ['Dosa'], total: 250 }],
  ])('replaces the items: %s', async (_name, fields) => {
    expect(await parse({ restaurant_id: RESTAURANT, ...fields })).toEqual({
      restaurant_id: RESTAURANT,
      total: 250,
      notes: null,
    });
  });

  it.each<[string, unknown]>([
    ['a menu item', ORDERED],
    ['a complete item', [{ name: 'Dosa', price: 99, quantity: 1 }]],
  ])('is ignored and not checked next to %s', async (_name, items) => {
    expect(await parse({ ...ONE_LINE, items, total: 'wrong' })).toEqual({
      ...ONE_LINE,
      items,
      notes: null,
    });
  });

  it('does not help when another item has a menu_item_id', async () => {
    const items = [...ORDERED, { name: 'Idli' }];

    expect(await wrongIn({ items, total: 250 })).toEqual(['items[1].price']);
  });

  it.each([0, -1, 0.001, 100_000.01, '250', true])('is refused: %p', async (amount) => {
    expect(await wrongFields({ restaurant_id: RESTAURANT, amount })).toEqual(['total']);
  });

  it.each([0.01, 100_000])('is accepted at the limit: %d', async (total) => {
    expect((await parseNewOrder({ restaurant_id: RESTAURANT, total })).total).toBe(total);
  });
});

describe('the delivery location', () => {
  it.each<[string, object]>([
    ['delivery', { delivery: HERE }],
    ['dropoff', { dropoff: HERE }],
    ['delivery_location', { delivery_location: HERE }],
    ['delivery_lat and delivery_lng', { delivery_lat: HERE.lat, delivery_lng: HERE.lng }],
    ['lat and lng', HERE],
    ['the first of two', { delivery: HERE, dropoff: THERE, ...THERE }],
    ['the next one after null', { delivery: null, dropoff: HERE }],
    ['the next one after {}', { delivery: {}, dropoff: HERE }],
    ['the next one after empty coordinates', { delivery: { lat: null, lng: null }, ...HERE }],
  ])('can be %s', async (_name, fields) => {
    expect(await parseDelivery(fields)).toEqual({ ...HERE, address: null });
  });

  it.each<[string, object]>([
    ['nothing', {}],
    ['null', { delivery: null }],
    ['a blank address', { delivery: { address: '  ' }, dropoff: ' ' }],
  ])('can be missing: %s', async (_name, fields) => {
    expect(await parseDelivery(fields)).toBeUndefined();
  });

  it.each<[string, object]>([
    ['an object', { delivery: { address: ' 12 Main St ' } }],
    ['a text', { dropoff: '12 Main St' }],
  ])('can be only an address, as %s', async (_name, fields) => {
    const { lat, lng, address } = (await parseDelivery(fields))!;

    expect([lat, lng, address]).toEqual([undefined, undefined, '12 Main St']);
  });

  it.each<[string, object, string | null]>([
    ['its own', { delivery: { ...HERE, address: 'A' } }, 'A'],
    ['one from before', { dropoff: 'A', ...HERE }, 'A'],
    ['one from after', { delivery: HERE, dropoff: 'A' }, 'A'],
    ['the first of two', { delivery: { address: 'A' }, dropoff: { ...HERE, address: 'B' } }, 'A'],
    ['not the one of another place', { delivery: HERE, dropoff: { ...THERE, address: 'B' } }, null],
  ])('keeps an address: %s', async (_name, fields, address) => {
    expect(await parseDelivery(fields)).toEqual({ ...HERE, address });
  });

  it.each<[string, object, string]>([
    ['only a lat', { delivery: { lat: 12.97 } }, 'delivery.lng'],
    ['only a lng', { lng: 77.59 }, 'delivery.lat'],
    ['null as lng', { delivery: { lat: 12.97, lng: null } }, 'delivery.lng'],
    [
      'only a lat, although the next one is complete',
      { delivery: { lat: 1 }, ...HERE },
      'delivery.lng',
    ],
    ['a lat above 90', { lat: 90.1, lng: 0 }, 'delivery.lat'],
    ['a lng below -180', { delivery_lat: 0, delivery_lng: -180.1 }, 'delivery.lng'],
    ['a lat as text', { dropoff: { lat: '12.97', lng: 77.59 } }, 'delivery.lat'],
    ['a number', { delivery: 5 }, 'delivery'],
    ['a list', { dropoff: [HERE] }, 'delivery'],
    ['an address that is a number', { delivery: { ...HERE, address: 5 } }, 'delivery.address'],
    ['an address of 301 characters', { dropoff: 'A'.repeat(301) }, 'delivery.address'],
    ['an address with broken Unicode', { dropoff: 'A\udc00' }, 'delivery.address'],
  ])('is refused: %s', async (_name, fields, field) => {
    expect(await wrongIn(fields)).toEqual([field]);
  });

  it('is accepted at the limits', async () => {
    const delivery = { lat: -90, lng: 180, address: 'A'.repeat(300) };

    expect(await parseDelivery({ delivery })).toEqual(delivery);
  });
});

describe('notes', () => {
  it.each([
    [undefined, null],
    [null, null],
    ['   ', null],
    [' No onions ', 'No onions'],
    ['🍅', '🍅'],
    ['N'.repeat(500), 'N'.repeat(500)],
  ])('%j becomes %j', async (notes, expected) => {
    expect((await parseNewOrder({ ...ONE_LINE, notes })).notes).toBe(expected);
  });

  it.each([5, ['No onions'], 'N'.repeat(501), 'No\0onions', '\ud83c'])(
    'refuse %j',
    async (notes) => {
      expect(await wrongIn({ notes })).toEqual(['notes']);
    },
  );
});

describe('the whole body', () => {
  it.each<[string, unknown]>([
    ['missing', undefined],
    ['null', null],
    ['a list', [ONE_LINE]],
    ['a text', 'order'],
    ['empty', {}],
  ])('is refused when it is %s', async (_name, body) => {
    expect(await wrongFields(body)).toEqual(['restaurant_id', 'items']);
  });

  it.each([undefined, null, 5, 'dosa'])('is refused with restaurant_id %p', async (id) => {
    expect(await wrongIn({ restaurant_id: id })).toEqual(['restaurant_id']);
  });
});
