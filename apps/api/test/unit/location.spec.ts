import { type Redis, ReplyError } from 'ioredis';
import { AppConfig } from '../../src/common/config/app-config';
import { AppException } from '../../src/common/errors/app.exception';
import { parsePing } from '../../src/modules/location/location.dto';
import {
  isOnline,
  LocationService,
  offlineLimit,
} from '../../src/modules/location/location.service';
import type { JobsService } from '../../src/queue/jobs.service';

const PLACE = { lat: 12.97, lng: 77.59 };
// JSON.parse() reads such a number as infinite.
const INFINITE = JSON.parse('1e999') as number;

describe('parsePing', () => {
  it.each([
    ['only the coordinates', PLACE, PLACE],
    ['everything', { ...PLACE, heading: 90, speed: 6.2 }, { ...PLACE, heading: 90, speed: 6.2 }],
    ['the long names', { latitude: 12.97, longitude: 77.59 }, PLACE],
    ['one long name', { lat: 12.97, longitude: 77.59 }, PLACE],
    ['a short name that is null', { lat: null, latitude: 12.97, lng: 77.59 }, PLACE],
    ['both names: the short one wins', { ...PLACE, latitude: 1, longitude: 2 }, PLACE],
    ['zero', { lat: 0, lng: 0, heading: 0, speed: 0 }, { lat: 0, lng: 0, heading: 0, speed: 0 }],
    ['the upper limits', { lat: 85, lng: 180, heading: 360 }, { lat: 85, lng: 180, heading: 360 }],
    ['the lower limits', { lat: -85, lng: -180 }, { lat: -85, lng: -180 }],
    ['unknown fields', { ...PLACE, accuracy: 5, rider_id: 'x' }, PLACE],
  ])('accepts %s', async (_name, body, expected) => {
    expect({ ...(await parsePing(body)) }).toEqual(expected);
  });

  it.each([null, -1, 360.1, INFINITE])('takes a heading of %p as unknown', async (heading) => {
    expect((await parsePing({ ...PLACE, heading })).heading).toBeUndefined();
  });

  it.each([null, -1, INFINITE])('takes a speed of %p as unknown', async (speed) => {
    expect((await parsePing({ ...PLACE, speed })).speed).toBeUndefined();
  });

  it.each(['2020-01-01T00:00:00Z', '2099-01-01T00:00:00Z', 'yesterday', 5, null, {}])(
    'ignores recorded_at: %p',
    async (recorded_at) => {
      expect({ ...(await parsePing({ ...PLACE, recorded_at })) }).toEqual(PLACE);
    },
  );

  it.each<[string[], unknown]>([
    [['lat', 'lng'], undefined],
    [['lat', 'lng'], null],
    [['lat', 'lng'], {}],
    [['lat', 'lng'], [PLACE]],
    [['lat', 'lng'], 'text'],
    [['lat'], { lng: 77.59 }],
    [['lat'], { lat: null, latitude: null, lng: 77.59 }],
    [['lat'], { ...PLACE, lat: 85.0001 }],
    [['lat'], { ...PLACE, lat: -85.0001 }],
    [['lat'], { ...PLACE, lat: 90 }],
    [['lat'], { ...PLACE, lat: '12.97', latitude: 12.97 }],
    [['lat'], { latitude: '12.97', lng: 77.59 }],
    [['lat'], { ...PLACE, lat: INFINITE }],
    [['lng'], { ...PLACE, lng: 180.0001 }],
    [['lng'], { ...PLACE, lng: -181 }],
    [['lng'], { ...PLACE, lng: '77.59' }],
    [['heading'], { ...PLACE, heading: '90' }],
    [['heading'], { ...PLACE, heading: true }],
    [['speed'], { ...PLACE, speed: '6.2' }],
    [['speed'], { ...PLACE, speed: {} }],
  ])('refuses with a problem in %j: %j', async (fields, body) => {
    const error = await parsePing(body).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(AppException);
    const { code, details } = error as AppException;
    expect(code).toBe('VALIDATION_FAILED');
    expect((details.fields as { field: string }[]).map(({ field }) => field)).toEqual(fields);
  });
});

describe('isOnline', () => {
  const now = 1_766_300_000_000;
  const limit = offlineLimit(now, 60);

  it.each([
    ['a ping right now', String(now), true],
    ['59.999 s of silence', String(now - 59_999), true],
    ['60.000 s of silence', String(now - 60_000), false],
    ['no ping', null, false],
  ])('%s', (_name, lastSeen, expected) => {
    expect(isOnline(lastSeen, limit)).toBe(expected);
  });
});

// All other errors are tested with a real Redis, which cannot be brought into this state reliably.
it('answers a ping with 503 while Redis is still loading its data', async () => {
  const loading = new (ReplyError as new (message: string) => Error)(
    'LOADING Redis is loading the dataset in memory',
  );
  const discarded = new (ReplyError as new (message: string) => Error)(
    'EXECABORT Transaction discarded because of previous errors.',
  );
  const transaction: object = new Proxy(
    {},
    {
      get: (_target, command) =>
        command === 'exec'
          ? () => Promise.reject(Object.assign(discarded, { previousErrors: [loading] }))
          : () => transaction,
    },
  );
  const redis = { multi: () => transaction } as unknown as Redis;
  const error = await new LocationService(redis, new AppConfig(), {} as JobsService)
    .recordPing('rider', PLACE)
    .catch((reason: unknown) => reason);

  expect(error).toMatchObject({ code: 'SERVICE_UNAVAILABLE', cause: loading });
});
