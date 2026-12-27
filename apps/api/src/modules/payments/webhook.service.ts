import { Inject, Injectable, Logger } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { eq, sql } from 'drizzle-orm';
import { AppConfig } from '../../common/config/app-config';
import { AppException } from '../../common/errors/app.exception';
import { toPaise } from '../../common/money';
import {
  DATABASE,
  type Database,
  type DatabaseOrTransaction,
} from '../../database/connect-database';
import { payments, webhookEvents } from '../../database/schema/payments';
import { inTransaction } from '../../database/transaction';
import { AfterStatusChange, type StatusChange } from '../orders/after-status-change';
import { OrderStatusService } from '../orders/order-status.service';
import { type LockedOrder, OrdersService } from '../orders/orders.service';
import { verify } from './signature';
import { readEvent, WebhookEvent } from './webhook-event';
import { WebhookMetrics, WebhookResult } from './webhook-metrics';
import { WebhookResponse } from './webhook.dto';

// The sender chooses the order id, so it can have any length.
const MAX_LOGGED_ID_LENGTH = 100;

const REJECTIONS = {
  INVALID_SIGNATURE: 'invalid_signature',
  SIGNATURE_EXPIRED: 'signature_expired',
  VALIDATION_FAILED: 'invalid_body',
  DUPLICATE_EVENT: 'duplicate_event',
} as const satisfies Record<string, WebhookResult>;

type Outcome = Extract<
  WebhookResult,
  'processed' | 'unknown_type' | 'unknown_order' | 'duplicate_event'
>;

/** What the transaction has saved. */
interface Result {
  outcome: Outcome;
  /** Only if the payment has accepted the order. */
  change?: StatusChange;
}

type Payment = NonNullable<WebhookEvent['payment']>;

/** Receives the events of the payment provider (master plan §15). */
@Injectable()
export class WebhookService {
  private readonly logger = new Logger(WebhookService.name);

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly orders: OrdersService,
    private readonly orderStatus: OrderStatusService,
    private readonly afterStatusChange: AfterStatusChange,
    private readonly metrics: WebhookMetrics,
    private readonly config: AppConfig,
  ) {}

  /** Nothing of the body is read before its signature is checked. */
  async receive(header: string | undefined, rawBody: Uint8Array): Promise<WebhookResponse> {
    const signedAt = this.checkSignature(header, rawBody);
    const event = await this.read(rawBody);

    // Logged, counted and published afterwards, because the transaction can run several times.
    const { outcome, change } = await inTransaction(this.database, (tx) =>
      this.process(tx, event, signedAt),
    );
    if (outcome === 'duplicate_event') {
      this.noteRejection('DUPLICATE_EVENT', event.id);
      throw new AppException('DUPLICATE_EVENT', 'This event was already processed.');
    }

    this.metrics.count(outcome);
    if (change) await this.afterStatusChange.run(change);
    if (outcome === 'processed') return { received: true, result: 'processed' };
    if (outcome === 'unknown_type') return { received: true, result: 'ignored' };
    this.logUnknownOrder(event);
    return { received: true, result: 'ignored', reason: 'ORDER_NOT_FOUND' };
  }

  /** Returns the time of the signature. Uses our clock, so that a forged request costs no query. */
  private checkSignature(header: string | undefined, rawBody: Uint8Array): Date {
    const { WEBHOOK_SECRET: secret, WEBHOOK_TOLERANCE_SECONDS: tolerance } = this.config;
    const now = Math.floor(Date.now() / 1000);
    const result = verify({ secret, header, rawBody, now, tolerance });
    if (typeof result === 'number') return new Date(result * 1000);

    this.noteRejection(result);
    throw new AppException(
      result,
      result === 'SIGNATURE_EXPIRED'
        ? `The timestamp of the signature is more than ${tolerance} seconds away from our time.`
        : 'The X-Signature header is missing, malformed or does not match the body.',
    );
  }

  private async read(rawBody: Uint8Array): Promise<WebhookEvent> {
    try {
      return await readEvent(rawBody);
    } catch (error) {
      if (error instanceof AppException) this.noteRejection('VALIDATION_FAILED');
      throw error;
    }
  }

  /** Saves the event and everything that it changes, or nothing (§15.3). */
  private async process(
    tx: DatabaseOrTransaction,
    event: WebhookEvent,
    signedAt: Date,
  ): Promise<Result> {
    // Of several equal events, all others wait here until the first one is saved or undone.
    const [created] = await tx
      .insert(webhookEvents)
      .values({ id: event.id, type: event.type, signatureTimestamp: signedAt })
      .onConflictDoNothing({ target: webhookEvents.id })
      .returning({ id: webhookEvents.id });
    if (!created) return { outcome: 'duplicate_event' };

    const result: Result = event.payment
      ? await this.pay(tx, event, event.payment)
      : { outcome: 'unknown_type' };
    await tx
      .update(webhookEvents)
      .set({
        processedAt: sql`clock_timestamp()`,
        result: result.outcome === 'processed' ? 'processed' : 'ignored',
      })
      .where(eq(webhookEvents.id, event.id));
    return result;
  }

  private async pay(
    tx: DatabaseOrTransaction,
    event: WebhookEvent,
    { orderId, amount }: Payment,
  ): Promise<Result> {
    // Postgres refuses to compare an id with a text that is not a UUID.
    const locked = isUUID(orderId) ? await this.orders.lock(tx, orderId) : undefined;
    if (!locked) return { outcome: 'unknown_order' };

    const { order, now } = locked;
    const amountPaise = toPaise(amount);
    const { status, change } = await this.changeOrder(tx, locked);
    await tx.insert(payments).values({
      orderId: order.id,
      providerEventId: event.id,
      amountPaise,
      amountMismatch: amountPaise !== order.totalPaise,
      status,
      raw: event.raw,
      createdAt: now,
    });
    return { outcome: 'processed', change };
  }

  /** Every case of §15.4 for a known order. Returns the status of the payment, and the change of the order. */
  private async changeOrder(
    tx: DatabaseOrTransaction,
    locked: LockedOrder,
  ): Promise<{ status: 'SUCCEEDED' | 'DUPLICATE_PAYMENT'; change?: StatusChange }> {
    const { paymentStatus, status } = locked.order;
    if (paymentStatus !== 'PENDING') return { status: 'DUPLICATE_PAYMENT' };

    if (status === 'CANCELLED') {
      await this.orderStatus.refundLatePayment(tx, locked);
      return { status: 'SUCCEEDED' };
    }
    return { status: 'SUCCEEDED', change: await this.orderStatus.acceptPaid(tx, locked) };
  }

  private noteRejection(reason: keyof typeof REJECTIONS, eventId?: string): void {
    this.logger.warn({ reason, event_id: eventId }, 'webhook.rejected');
    this.metrics.count(REJECTIONS[reason]);
  }

  /** The database keeps only the id of such an event. This line is the only way to find the money. */
  private logUnknownOrder({ id, payment }: WebhookEvent): void {
    this.logger.warn(
      {
        reason: 'ORDER_NOT_FOUND',
        event_id: id,
        order_id: payment?.orderId.slice(0, MAX_LOGGED_ID_LENGTH),
        amount: payment?.amount,
      },
      'webhook.ignored',
    );
  }
}
