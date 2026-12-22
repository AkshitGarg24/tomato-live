import { withTimeout } from '../../src/common/with-timeout';

describe('withTimeout', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('returns the result and stops its timer', async () => {
    await expect(withTimeout(Promise.resolve('done'), 1_000)).resolves.toBe('done');

    expect(jest.getTimerCount()).toBe(0);
  });

  it('passes an error on and stops its timer', async () => {
    await expect(withTimeout(Promise.reject(new Error('broken')), 1_000)).rejects.toThrow('broken');

    expect(jest.getTimerCount()).toBe(0);
  });

  it('fails when the work takes too long', async () => {
    const result = withTimeout(new Promise(() => undefined), 1_000);
    jest.advanceTimersByTime(1_000);

    await expect(result).rejects.toThrow('no answer within 1000 ms');
  });
});
