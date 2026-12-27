import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/auth/public.decorator';
import {
  ApiErrorResponse,
  ApiInvalidInput,
} from '../../common/errors/api-error-response.decorator';
import { NoRateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { PaymentEventDto, WebhookResponse } from './webhook.dto';
import { WebhookService } from './webhook.service';

/** Also the path of the raw body parser in bootstrap.ts. */
export const WEBHOOK_PATH = '/api/payments/webhook';

@ApiTags('Payments')
@NoRateLimit()
@Controller(WEBHOOK_PATH)
// No user token: the signature proves who sent the request.
@Public()
export class WebhookController {
  constructor(private readonly webhooks: WebhookService) {}

  @Post()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Receive an event of the payment provider',
    description:
      'A successful payment moves the order to ACCEPTED. A cancelled order stays CANCELLED and its ' +
      'payment_status becomes REFUND_PENDING. A second payment of a paid order is recorded, but ' +
      'does not change the order. All three get the result "processed". Every event id is ' +
      'processed once. Events of an unknown type or for an unknown order are ignored.',
  })
  @ApiHeader({
    name: 'X-Signature',
    required: true,
    description:
      't=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>. The body is signed exactly ' +
      'as it is sent, including spaces.',
    schema: { type: 'string', example: `t=1766300000,v1=${'5f2b'.repeat(16)}` },
  })
  @ApiBody({ type: PaymentEventDto })
  @ApiOkResponse({ type: WebhookResponse })
  // The first of these three is the example in the documentation.
  @ApiErrorResponse('INVALID_SIGNATURE', 'The signature is missing, malformed or wrong.', {
    message: 'The X-Signature header is missing, malformed or does not match the body.',
  })
  @ApiErrorResponse('SIGNATURE_EXPIRED', 'The timestamp is too old, or too far in the future.', {
    message: 'The timestamp of the signature is more than 300 seconds away from our time.',
  })
  @ApiInvalidInput('data.amount', 'must be a number from 0.01 to 21474836.47')
  @ApiErrorResponse('DUPLICATE_EVENT', 'This event id was already processed. Nothing changed.', {
    message: 'This event was already processed.',
  })
  @ApiErrorResponse('PAYLOAD_TOO_LARGE', 'The body is larger than 1 MB.', {
    message: 'request entity too large',
  })
  @ApiErrorResponse('UNSUPPORTED_MEDIA_TYPE', 'The body is compressed.', {
    message: 'content encoding unsupported',
  })
  @ApiErrorResponse('SERVICE_UNAVAILABLE', 'The database is busy. Send the same event again.', {
    message: 'The database is busy or not reachable. Nothing was saved, so you can try again.',
  })
  receive(
    @Headers('x-signature') signature: string | undefined,
    // The bytes, not parsed. The parser sets nothing for a request without a body.
    @Body() rawBody: Buffer = Buffer.alloc(0),
  ): Promise<WebhookResponse> {
    return this.webhooks.receive(signature, rawBody);
  }
}
