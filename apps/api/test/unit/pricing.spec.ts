import { toPaise } from '../../src/common/money';
import { MAX_SUBTOTAL_PAISE, priceOfTotal, priceOrder } from '../../src/modules/orders/pricing';

const line = (rupees: number, quantity = 1) => ({ unitPricePaise: toPaise(rupees), quantity });

describe('priceOrder', () => {
  it('adds all lines and the delivery fee', () => {
    expect(priceOrder([line(199, 2), line(50.5)], 1.5)).toEqual({
      subtotalPaise: 44_850,
      deliveryFeePaise: 3_600,
      totalPaise: 48_450,
    });
  });

  it('has no rounding errors', () => {
    // In rupees, 19.99 * 3 is 59.97 but 0.1 * 3 is 0.30000000000000004.
    expect(priceOrder([line(19.99, 3), line(0.1, 3)], 0).subtotalPaise).toBe(6_027);
  });

  it.each([
    [0, 2_000],
    [0.001, 2_800],
    [0.999, 2_800],
    [1, 2_800],
    [1.001, 3_600],
  ])('charges for every started kilometre: %d km', (distanceKm, deliveryFeePaise) => {
    expect(priceOrder([line(100)], distanceKm)).toMatchObject({ deliveryFeePaise });
  });

  it('accepts a subtotal at the limit and refuses one paisa more', () => {
    const atLimit = line(100_000, 10);
    expect(priceOrder([atLimit], 0).subtotalPaise).toBe(MAX_SUBTOTAL_PAISE);

    expect(() => priceOrder([atLimit, line(0.01)], 0)).toThrow(
      expect.objectContaining({
        code: 'VALIDATION_FAILED',
        details: { fields: [{ field: 'items', issue: 'must not cost more than 1000000 rupees' }] },
      }) as Error,
    );
  });
});

describe('priceOfTotal', () => {
  it('adds no delivery fee', () => {
    expect(priceOfTotal(25_000)).toEqual({
      subtotalPaise: 25_000,
      deliveryFeePaise: 0,
      totalPaise: 25_000,
    });
  });
});
