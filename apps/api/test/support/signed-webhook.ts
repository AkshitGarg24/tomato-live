import { createHmac, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

// Signs webhooks as docs/BRIEF.md describes it. Not with sign() from our code: a mistake there would
// be on both sides and stay hidden.

/** The WEBHOOK_SECRET of createTestApp(). */
const TEST_SECRET = 'webhook-secret';

export const unixNow = () => Math.floor(Date.now() / 1000);

/** A payment in rupees with a new event id. */
export const paymentOf = (orderId: string, amount: number, id = `evt_${randomUUID()}`) => ({
  id,
  type: 'payment.succeeded',
  data: { order_id: orderId, amount },
});

export function signatureOf(body: string | Buffer, t = unixNow(), secret = TEST_SECRET): string {
  const signature = createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex');
  return `t=${t},v1=${signature}`;
}

interface WebhookOptions {
  /** The complete header. Null sends none. */
  signature?: string | null;
  path?: string;
  headers?: Record<string, string>;
}

/** Sends the webhook at once, correctly signed by default. An object becomes compact JSON. */
export async function sendWebhook(
  app: NestExpressApplication,
  body: object | string,
  { signature, path = '/api/payments/webhook', headers }: WebhookOptions = {},
): Promise<request.Response> {
  const bytes = Buffer.isBuffer(body)
    ? body
    : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const header = signature === undefined ? signatureOf(bytes) : signature;
  return (
    request(app.getHttpServer())
      .post(path)
      .set({
        'Content-Type': 'application/json',
        ...(header !== null && { 'X-Signature': header }),
        ...headers,
      })
      // Otherwise supertest writes a JSON description of the buffer.
      .serialize((data) => data as string)
      .send(bytes)
  );
}
