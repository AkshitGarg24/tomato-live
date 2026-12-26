import type { DatabaseOrTransaction } from '../../database/connect-database';
import { orderEvents } from '../../database/schema/orders';

type EventRow = typeof orderEvents.$inferInsert;

interface NewOrderEvent extends Pick<EventRow, 'orderId' | 'type' | 'actorType' | 'payload'> {
  /** Null for the system. */
  actorId: string | null;
  /** The time of the change itself. The default of the column is the start of the transaction. */
  createdAt: Date;
}

/** Adds a row to the timeline, in the transaction of the change that it describes. Returns its id. */
export async function addOrderEvent(
  tx: DatabaseOrTransaction,
  event: NewOrderEvent,
): Promise<number> {
  const [id] = await addOrderEvents(tx, [event]);
  return id!;
}

/** The same for several events, at least one. */
export async function addOrderEvents(
  tx: DatabaseOrTransaction,
  events: NewOrderEvent[],
): Promise<number[]> {
  const rows = await tx.insert(orderEvents).values(events).returning({ id: orderEvents.id });
  return rows.map(({ id }) => id);
}
