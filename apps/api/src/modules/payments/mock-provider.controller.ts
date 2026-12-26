import { Body, Controller, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ApiNeedsToken } from '../../common/auth/api-needs-token.decorator';
import type { AuthUser } from '../../common/auth/auth-user';
import {
  ApiErrorResponse,
  ApiInvalidInput,
} from '../../common/errors/api-error-response.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { EvalEnabledGuard } from '../eval/eval-enabled.guard';
import { MockPaymentDto } from './mock-provider.dto';
import { MockProviderService } from './mock-provider.service';
import { WebhookResponse } from './webhook.dto';

@ApiTags('Payments')
@ApiNeedsToken()
@Controller('api/mock-provider')
@UseGuards(EvalEnabledGuard)
export class MockProviderController {
  constructor(private readonly mockProvider: MockProviderService) {}

  @Post('pay')
  @HttpCode(200)
  @Roles('customer')
  @ApiOperation({
    summary: 'Pay your own order without a real provider (customer, only in eval mode)',
    description:
      'Sends a signed event to POST /api/payments/webhook, and returns the status and the body of ' +
      'its answer. Each order can be paid once in this way. The result "processed" does not always ' +
      'mean ACCEPTED: see the webhook for cancelled and already paid orders.',
  })
  @ApiOkResponse({ type: WebhookResponse })
  @ApiInvalidInput('order_id', 'must be a UUID')
  // The first of these two is the example in the documentation.
  @ApiErrorResponse('NOT_FOUND', 'The order does not exist or is not yours.', {
    message: 'Order not found.',
  })
  @ApiErrorResponse('EVAL_DISABLED', 'EVAL_HOOKS_ENABLED is not true on this server.', {
    message: 'Eval hooks are turned off on this server.',
  })
  @ApiErrorResponse('DUPLICATE_EVENT', 'You already paid this order here. Nothing changed.', {
    message: 'This event was already processed.',
  })
  @ApiErrorResponse('INTERNAL_ERROR', 'The webhook did not answer. Read the order.', {
    message:
      'The webhook did not answer, so the result of the payment is unknown. Read the order to ' +
      'see it. You can safely try again.',
  })
  @ApiErrorResponse('SERVICE_UNAVAILABLE', 'The database is busy. Nothing was saved.', {
    message: 'The database is busy or not reachable. Nothing was saved, so you can try again.',
  })
  async pay(
    @CurrentUser() user: AuthUser,
    @Body() { order_id }: MockPaymentDto,
    @Req() req: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<WebhookResponse> {
    const { status, body } = await this.mockProvider.pay(user, order_id, {
      port: req.socket.localPort,
      requestId: req.id as string,
    });
    response.status(status);
    return body;
  }
}
