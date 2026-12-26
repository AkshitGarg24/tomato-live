import { createHash } from 'node:crypto';
import { and, eq, lt, sql } from 'drizzle-orm';
import { AppException } from '../../common/errors/app.exception';
import type { DatabaseOrTransaction } from '../../database/connect-database';
import { idempotencyKeys } from '../../database/schema/orders';
import { NewOrderDto } from './new-order.dto';
import { OrderDto } from './orders.dto';

// Master plan §9.5.

/** Tells the client that the response is the stored one of an earlier request. */
export const REPLAYED_HEADER = 'Idempotent-Replayed';

const KEPT_HOURS = 24;

/** One request that has an Idempotency-Key. Keys of different users are independent. */
export interface KeyedRequest {
  userId: string;
  key: string;
  requestHash: string;
}

/**
 * The same for all bodies that mean the same order, because it is made from the canonical body. Fields
 * without a value are left out.
 */
export function requestHash(order: NewOrderDto): string {
  return createHash('sha256').update(JSON.stringify(order, sortFields)).digest('hex');
}

function sortFields(_name: string, value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Reserves the key until the end of the transaction. Returns nothing if this request must create the
 * order, or the stored order if an earlier request did. While a parallel request with the same key is
 * still running, the INSERT waits for its end.
 */
export async function claimKey(
  tx: DatabaseOrTransaction,
  request: KeyedRequest,
): Promise<OrderDto | undefined> {
  // Twice, because the cleanup of old keys can delete the row between the INSERT and the SELECT.
  for (let attempt = 1; attempt <= 2; attempt++) {
    const [claimed] = await tx
      .insert(idempotencyKeys)
      .values(request)
      .onConflictDoNothing()
      .returning({ key: idempotencyKeys.key });
    if (claimed) return undefined;

    const [stored] = await tx.select().from(idempotencyKeys).where(isKeyOf(request));
    if (!stored) continue;
    if (stored.requestHash !== request.requestHash) {
      throw new AppException(
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used for another order. Use a new key.',
      );
    }
    // Impossible, because both are saved together. Without the error, there would be a second order.
    if (stored.responseBody === null) throw new Error('The idempotency key has no response');
    return stored.responseBody as OrderDto;
  }
  throw new Error('The idempotency key was deleted twice during one request');
}

/** Stores the response for later requests with the same key, in the transaction of the order. */
export async function saveResponse(
  tx: DatabaseOrTransaction,
  request: KeyedRequest,
  order: OrderDto,
): Promise<void> {
  await tx
    .update(idempotencyKeys)
    .set({ responseStatus: 201, responseBody: order, orderId: order.id })
    .where(isKeyOf(request));
}

/** Returns how many keys were too old. A request can use such a key again for a new order. */
export async function deleteOldKeys(database: DatabaseOrTransaction): Promise<number> {
  const { rowCount } = await database
    .delete(idempotencyKeys)
    .where(lt(idempotencyKeys.createdAt, sql`now() - ${KEPT_HOURS} * interval '1 hour'`));
  return rowCount ?? 0;
}

function isKeyOf({ userId, key }: KeyedRequest) {
  return and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key));
}
