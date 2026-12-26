import { sign, SignedWebhook, verify } from '../../src/modules/payments/signature';

// The signature was calculated with openssl, not with our code:
// printf '%s' '<T>.<BODY>' | openssl dgst -sha256 -hmac whsec_aiopen_r2_test
const SECRET = 'whsec_aiopen_r2_test';
const T = 1_766_300_000;
const BODY =
  '{"id":"evt_1","type":"payment.succeeded","data":{"order_id":"0b8f7c1e-2f64-4c58-9d0e-6a1b2c3d4e5f","amount":426}}';
const V1 = 'ff5a71a2aecb0e4fdcb77bd371127c235e5a686f08fd6c3b229f719bd3179fd0';
const HEADER = `t=${T},v1=${V1}`;
const WRONG = '0'.repeat(64);

const check = (changes: Partial<SignedWebhook> = {}) =>
  verify({
    secret: SECRET,
    header: HEADER,
    rawBody: Buffer.from(BODY),
    now: T,
    tolerance: 300,
    ...changes,
  });

describe('the example calculated with openssl', () => {
  it('is accepted', () => {
    expect(check()).toBe(T);
  });

  it('is what sign() produces', () => {
    expect(sign(SECRET, T, Buffer.from(BODY))).toBe(HEADER);
  });
});

describe('a wrong signature', () => {
  it.each<[string, Partial<SignedWebhook>]>([
    ['one changed byte', { rawBody: Buffer.from(BODY.replace('426', '427')) }],
    ['one more space', { rawBody: Buffer.from(`${BODY} `) }],
    ['no body', { rawBody: Buffer.alloc(0) }],
    ['another secret', { secret: 'whsec_other' }],
    ['a new t with the old v1', { header: `t=${T + 1},v1=${V1}` }],
    ['another v1', { header: `t=${T},v1=${WRONG}` }],
  ])('is refused: %s', (_name, changes) => {
    expect(check(changes)).toBe('INVALID_SIGNATURE');
  });
});

describe('the header', () => {
  it.each<[string, string | undefined]>([
    ['missing', undefined],
    ['empty', ''],
    ['some text', 'signature'],
    ['without t', `v1=${V1}`],
    ['without v1', `t=${T}`],
    ['with only a v0', `t=${T},v0=${V1}`],
    ['with two t', `t=${T},t=${T + 1},v1=${V1}`],
    ['with the same t twice', `t=${T},t=${T},v1=${V1}`],
    ['with capital names', `T=${T},V1=${V1}`],
    ['with an empty t', `t=,v1=${V1}`],
    ['with a t of 13 digits', `t=000${T},v1=${V1}`],
    ['with a sign in t', `t=+${T},v1=${V1}`],
    ['with a negative t', `t=-${T},v1=${V1}`],
    ['with a decimal point in t', `t=${T}.0,v1=${V1}`],
    ['with letters in t', `t=1e9,v1=${V1}`],
    ['with a v1 of 63 digits', `t=${T},v1=${V1.slice(1)}`],
    ['with a v1 of 65 digits', `t=${T},v1=${V1}0`],
    ['with a v1 that is not hex', `t=${T},v1=${'g'.repeat(64)}`],
  ])('is refused: %s', (_name, header) => {
    expect(check({ header })).toBe('INVALID_SIGNATURE');
  });

  it.each([
    ['spaces around the parts', ` t=${T} , v1=${V1} `],
    ['another order', `v1=${V1},t=${T}`],
    ['unknown parts', `v0=${WRONG},t=${T},,text,v1=${V1},v2=a=b`],
    ['hex in capital letters', `t=${T},v1=${V1.toUpperCase()}`],
    ['several v1, only the last one correct', `t=${T},v1=${WRONG},v1=short,v1=${V1}`],
  ])('can have %s', (_name, header) => {
    expect(check({ header })).toBe(T);
  });

  it('can have a t with leading zeros, which are part of the signed text', () => {
    // Calculated with openssl for "00<T>.<BODY>".
    const signature = '634bbdb6bb375324ce0b3cc4f00378d76f26478868da69eed90ae496853f7429';

    expect(check({ header: `t=00${T},v1=${signature}` })).toBe(T);
    expect(check({ header: `t=00${T},v1=${V1}` })).toBe('INVALID_SIGNATURE');
  });
});

describe('the time window', () => {
  it.each([
    [300, 300],
    [-300, 300],
    [60, 60],
  ])('accepts %d s with a tolerance of %d s', (difference, tolerance) => {
    expect(check({ now: T + difference, tolerance })).toBe(T);
  });

  it.each([
    [301, 300],
    [-301, 300],
    [61, 60],
  ])('refuses %d s with a tolerance of %d s', (difference, tolerance) => {
    expect(check({ now: T + difference, tolerance })).toBe('SIGNATURE_EXPIRED');
  });

  it('is checked after the header', () => {
    expect(check({ header: `t=${T}`, now: T + 301 })).toBe('INVALID_SIGNATURE');
  });

  it('is checked before the signature', () => {
    expect(check({ header: `t=${T},v1=${WRONG}`, now: T + 301 })).toBe('SIGNATURE_EXPIRED');
  });
});

it('bytes that are not UTF-8 are signed as they are', () => {
  const rawBody = Buffer.from([0xff, 0xfe, 0x00]);
  const header = sign(SECRET, T, rawBody);

  expect(check({ header, rawBody })).toBe(T);
  // As text, both would become the same replacement character.
  expect(check({ header, rawBody: Buffer.from([0xfd, 0xfe, 0x00]) })).toBe('INVALID_SIGNATURE');
});
