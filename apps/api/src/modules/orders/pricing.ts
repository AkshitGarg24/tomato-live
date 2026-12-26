import { AppException } from '../../common/errors/app.exception';
import { toRupees } from '../../common/money';

// Master plan §11.3. All amounts are whole paise.

const BASE_FEE_PAISE = 2_000;
const FEE_PER_KM_PAISE = 800;
export const MAX_SUBTOTAL_PAISE = 100_000_000;

export interface PricedLine {
  unitPricePaise: number;
  quantity: number;
}

export interface Price {
  subtotalPaise: number;
  deliveryFeePaise: number;
  totalPaise: number;
}

/** The distance is the straight line from the restaurant to the customer. */
export function priceOrder(lines: PricedLine[], distanceKm: number): Price {
  const subtotalPaise = lines.reduce(
    (sum, { unitPricePaise, quantity }) => sum + unitPricePaise * quantity,
    0,
  );
  if (subtotalPaise > MAX_SUBTOTAL_PAISE) {
    throw new AppException('VALIDATION_FAILED', 'Request validation failed.', {
      fields: [
        { field: 'items', issue: `must not cost more than ${toRupees(MAX_SUBTOTAL_PAISE)} rupees` },
      ],
    });
  }
  // Every started kilometre counts.
  return withFee(subtotalPaise, BASE_FEE_PAISE + FEE_PER_KM_PAISE * Math.ceil(distanceKm));
}

/** For an order with only a total: the customer pays exactly what was sent (D17). */
export function priceOfTotal(totalPaise: number): Price {
  return withFee(totalPaise, 0);
}

function withFee(subtotalPaise: number, deliveryFeePaise: number): Price {
  return { subtotalPaise, deliveryFeePaise, totalPaise: subtotalPaise + deliveryFeePaise };
}
