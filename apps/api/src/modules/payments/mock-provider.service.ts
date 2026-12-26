import { Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import { AppConfig } from '../../common/config/app-config';
import { AppException } from '../../common/errors/app.exception';
import { REQUEST_ID_HEADER } from '../../common/request-id/request-id.middleware';
import { OrdersService } from '../orders/orders.service';
import { sign } from './signature';
import { WEBHOOK_PATH } from './webhook.controller';
import { PAYMENT_SUCCEEDED, PaymentEventDto, WebhookResponse } from './webhook.dto';

// Longer than the three waits of 5 s in the webhook: for a connection, the event and the order.
export const ANSWER_LIMIT_MS = 20_000;

/** The request of the customer, as far as the call of the webhook depends on it. */
export interface PayRequest {
  /** The port of our own server on which the request arrived. */
  port: number | undefined;
  /** The webhook gets the same id, so that the log lines of both requests can be found together. */
  requestId: string;
}

export interface WebhookAnswer {
  status: number;
  /** An error response if the webhook refused the event. */
  body: WebhookResponse;
}

/** Plays the payment provider: signs an event and sends it to our own webhook (master plan §15.5). */
@Injectable()
export class MockProviderService {
  private readonly logger = new Logger(MockProviderService.name);

  constructor(
    private readonly orders: OrdersService,
    private readonly config: AppConfig,
  ) {}

  async pay(user: AuthUser, orderId: string, request: PayRequest): Promise<WebhookAnswer> {
    // The ids below come from this order: the received one can contain capital letters.
    const order = await this.orders.getVisible(user, orderId);
    const event: PaymentEventDto = {
      // Always the same, so that a second click does not pay twice.
      id: `evt_mock_${order.id}`,
      type: PAYMENT_SUCCEEDED,
      data: { order_id: order.id, amount: order.total },
    };
    try {
      return await this.send(event, request);
    } catch (error) {
      this.logger.error({ err: error }, 'mock_provider.failed');
      throw new AppException(
        'INTERNAL_ERROR',
        'The webhook did not answer, so the result of the payment is unknown. Read the order to ' +
          'see it. You can safely try again.',
      );
    }
  }

  /** A real HTTP request, so that the payment takes the same way as one of a real provider. */
  private async send(
    event: PaymentEventDto,
    { port, requestId }: PayRequest,
  ): Promise<WebhookAnswer> {
    const rawBody = Buffer.from(JSON.stringify(event));
    const now = Math.floor(Date.now() / 1000);
    const response = await fetch(`http://127.0.0.1:${port}${WEBHOOK_PATH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature': sign(this.config.WEBHOOK_SECRET, now, rawBody),
        [REQUEST_ID_HEADER]: requestId,
      },
      body: rawBody,
      redirect: 'manual',
      signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
    });
    return { status: response.status, body: (await response.json()) as WebhookResponse };
  }
}
