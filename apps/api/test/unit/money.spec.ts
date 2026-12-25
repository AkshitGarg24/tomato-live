import { toPaise, toRupees } from '../../src/common/money';
import { isPrice } from '../../src/common/validation/is-price.decorator';

describe('toPaise and toRupees', () => {
  it.each([
    [0.01, 1],
    [19.99, 1_999],
    [1.15, 115],
    [438, 43_800],
    [438.5, 43_850],
    [100_000, 10_000_000],
  ])('convert ₹%d to %d paise and back', (rupees, paise) => {
    expect(toPaise(rupees)).toBe(paise);
    expect(toRupees(paise)).toBe(rupees);
  });

  it('keep every price up to ₹1,000 exact', () => {
    for (let paise = 1; paise <= 100_000; paise++) {
      if (!isPrice(toRupees(paise)) || toPaise(toRupees(paise)) !== paise) {
        throw new Error(`${paise} paise changed`);
      }
    }
  });
});

describe('isPrice', () => {
  it.each([0.01, 19.99, 199, 100_000])('accepts %d', (value) => {
    expect(isPrice(value)).toBe(true);
  });

  it.each([0, -1, 0.001, 19.999, 1e-7, 100_000.01, NaN, Infinity, '199', null, undefined])(
    'refuses %p',
    (value) => {
      expect(isPrice(value)).toBe(false);
    },
  );
});
