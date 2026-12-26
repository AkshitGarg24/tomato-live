import 'reflect-metadata';
import { AppException } from '../../src/common/errors/app.exception';
import { toPaise } from '../../src/common/money';
import { readEvent } from '../../src/modules/payments/webhook-event';

const ORDER = '0b8f7c1e-2f64-4c58-9d0e-6a1b2c3d4e5f';
const DATA = { order_id: ORDER, amount: 426 };
const EVENT = { id: 'evt_1', type: 'payment.succeeded', data: DATA };
const OTHER = { id: 'evt_1', type: 'payment.failed' };
const MANY = 400_000;

const read = (event: unknown) => readEvent(Buffer.from(JSON.stringify(event)));
const readText = (text: string) => readEvent(Buffer.from(text));

/** The names of the fields with problems, each once, or undefined for an error without fields. */
async function problem(result: Promise<unknown>): Promise<string[] | undefined> {
  const error: unknown = await result.catch((reason: unknown) => reason);
  if (!(error instanceof AppException))
    throw new Error(`Not refused as expected: ${String(error)}`);
  expect(error.code).toBe('VALIDATION_FAILED');
  const fields = error.details.fields as { field: string }[] | undefined;
  return fields && [...new Set(fields.map(({ field }) => field))];
}

const nested = (levels: number) => '['.repeat(levels) + ']'.repeat(levels);
/** The event as text with one more field. JSON.stringify() would crash with thousands of levels. */
const withField = (event: object, json: string) =>
  `${JSON.stringify(event).slice(0, -1)},"extra":${json}}`;

describe('a payment', () => {
  it('has the order, the amount and the complete event', async () => {
    expect(await read(EVENT)).toEqual({
      id: 'evt_1',
      type: 'payment.succeeded',
      payment: { orderId: ORDER, amount: 426 },
      raw: EVENT,
    });
  });

  it('keeps unknown fields only in raw', async () => {
    const event = { ...EVENT, livemode: false, data: { ...DATA, method: { name: 'UPI' } } };

    expect(await read(event)).toEqual({
      id: 'evt_1',
      type: 'payment.succeeded',
      payment: { orderId: ORDER, amount: 426 },
      raw: event,
    });
  });

  it.each([ORDER.toUpperCase(), 'order-1', ' 1 '])(
    'has the order id as received: %j',
    async (order_id) => {
      const { payment } = await read({ ...EVENT, data: { ...DATA, order_id } });

      expect(payment!.orderId).toBe(order_id);
    },
  );
});

describe('a body that is not an event', () => {
  it.each<[string, Uint8Array]>([
    ['empty', Buffer.alloc(0)],
    ['not JSON', Buffer.from('{"id":')],
    ['not UTF-8', Buffer.from([0x22, 0xff, 0x22])],
  ])('is refused without field names: %s', async (_name, rawBody) => {
    expect(await problem(readEvent(rawBody))).toBeUndefined();
  });

  it.each(['null', '[]', '"evt_1"', '5', '{}'])('is refused: %s', async (text) => {
    expect(await problem(readText(text))).toEqual(['id', 'type']);
  });

  it('may start with a byte order mark, as in the other endpoints', async () => {
    expect((await readText(`\ufeff${JSON.stringify(EVENT)}`)).id).toBe('evt_1');
  });
});

describe.each([
  ['a payment', EVENT],
  ['another type', OTHER],
])('the id of %s', (_name, event) => {
  it.each(['1', 'e'.repeat(255), ' evt 1 '])('is accepted as it is', async (id) => {
    expect((await read({ ...event, id })).id).toBe(id);
  });

  it.each([undefined, null, 5, {}, ['evt_1'], '', '  ', 'e'.repeat(256), 'evt\0', 'evt\ud800'])(
    'is refused: %j',
    async (id) => {
      expect(await problem(read({ ...event, id }))).toEqual(['id']);
    },
  );
});

describe('the type', () => {
  it.each(['payment.failed', 'Payment.Succeeded', 'payment.succeeded ', 't'.repeat(100)])(
    'can be unknown: %s',
    async (type) => {
      expect(await read({ ...EVENT, type })).toEqual({
        id: 'evt_1',
        type,
        raw: { ...EVENT, type },
      });
    },
  );

  it.each([undefined, null, 5, {}, '', 't'.repeat(101), 'type\0', '\udc00'])(
    'is refused: %j',
    async (type) => {
      expect(await problem(read({ ...EVENT, type }))).toEqual(['type']);
    },
  );
});

describe('an event of an unknown type', () => {
  it.each<[string, object]>([
    ['no data', {}],
    ['wrong data', { data: { order_id: 5, amount: 'a lot' } }],
    ['a zero character', { note: 'a\0b' }],
    ['a key with half of a Unicode pair', { '\ud800': 1 }],
  ])('is accepted with %s', async (_name, fields) => {
    expect(await read({ ...OTHER, ...fields })).toEqual({ ...OTHER, raw: { ...OTHER, ...fields } });
  });

  it.each([33, MANY])('is accepted with %d levels', async (levels) => {
    expect((await readText(withField(OTHER, nested(levels - 1)))).payment).toBeUndefined();
  });
});

describe('the data of a payment', () => {
  it.each([undefined, null, 5, 'data', [DATA], {}])('is refused: %j', async (data) => {
    expect(await problem(read({ ...EVENT, data }))).toEqual(['data.order_id', 'data.amount']);
  });

  it.each([undefined, null, 5, {}, '', '  ', 'order\0', '\ud800'])(
    'is refused with the order_id %j',
    async (order_id) => {
      expect(await problem(read({ ...EVENT, data: { ...DATA, order_id } }))).toEqual([
        'data.order_id',
      ]);
    },
  );

  it.each([
    [0.005, 1],
    [0.01, 1],
    [19.99, 1_999],
    [426.123, 42_612],
    [21_474_836.47, 2_147_483_647],
    [21_474_836.474, 2_147_483_647],
  ])('can have the amount %d, which is %d paise', async (amount, paise) => {
    const { payment } = await read({ ...EVENT, data: { ...DATA, amount } });

    expect(payment!.amount).toBe(amount);
    expect(toPaise(payment!.amount)).toBe(paise);
  });

  it.each(['0', '-1', '0.004', '21474836.48', '1e400', '"426"', 'null', 'true', '[426]'])(
    'is refused with the amount %s',
    async (amount) => {
      const text = `{"id":"evt_1","type":"payment.succeeded","data":{"order_id":"${ORDER}","amount":${amount}}}`;

      expect(await problem(readText(text))).toEqual(['data.amount']);
    },
  );

  it('is refused without an amount', async () => {
    expect(await problem(read({ ...EVENT, data: { order_id: ORDER } }))).toEqual(['data.amount']);
  });
});

describe('unknown fields of a payment', () => {
  it.each<[string, object]>([
    ['a zero character', { note: 'a\0b' }],
    ['half of a Unicode pair', { note: 'a\ud800' }],
    ['a zero character in a list', { notes: ['a', ['b\0']] }],
    ['a zero character in a key', { 'a\0b': 1 }],
    ['half of a Unicode pair in a nested key', { data: { ...DATA, more: { '\udc00': 1 } } }],
  ])('are refused with %s', async (_name, fields) => {
    expect(await problem(read({ ...EVENT, ...fields }))).toBeUndefined();
  });

  it('can have any other text', async () => {
    const event = { ...EVENT, नोट: '🍅\n"\\' };

    expect((await read(event)).raw).toEqual(event);
  });

  // The event itself is the first level.
  it('can have 32 levels', async () => {
    expect((await readText(withField(EVENT, nested(31)))).payment).toBeDefined();
  });

  it.each([33, MANY])('are refused with %d levels', async (levels) => {
    expect(await problem(readText(withField(EVENT, nested(levels - 1))))).toBeUndefined();
  });

  it('can have a very long list', async () => {
    const list = `[${'1,'.repeat(MANY)}1]`;

    expect((await readText(withField(EVENT, list))).payment).toBeDefined();
  });
});

describe('thousands of levels in a known field', () => {
  const deep = nested(MANY);

  it.each([
    ['id', `{"id":${deep},"type":"payment.failed"}`],
    ['type', `{"id":"evt_1","type":${deep}}`],
    [
      'data.order_id',
      `{"id":"evt_1","type":"payment.succeeded","data":{"order_id":${deep},"amount":1}}`,
    ],
    [
      'data.amount',
      `{"id":"evt_1","type":"payment.succeeded","data":{"order_id":"${ORDER}","amount":${deep}}}`,
    ],
  ])('are refused: %s', async (field, text) => {
    expect(await problem(readText(text))).toEqual([field]);
  });
});
