import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiNeedsToken } from '../../common/auth/api-needs-token.decorator';
import type { AuthUser } from '../../common/auth/auth-user';
import {
  ApiErrorResponse,
  ApiInvalidInput,
} from '../../common/errors/api-error-response.decorator';
import { RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { QuestionDto, SupportResponse } from './support.dto';
import { SupportService } from './support.service';

@ApiTags('AI support')
@ApiNeedsToken()
@Controller('api/support')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Post('ask')
  @HttpCode(200)
  @RateLimit(10)
  @Roles('customer', 'restaurant', 'admin')
  @ApiOperation({
    summary: 'Ask about an order, such as "Where is my order?" or "Why is it late?"',
    description:
      'The status, the ETA and the delay always come from the database. Customers ask about their ' +
      'own orders, restaurants about orders of their restaurant. An AI model of Google can write the ' +
      'answer. Google uses the question for its products and people may read it, so do not enter ' +
      'personal data.',
  })
  @ApiOkResponse({ type: SupportResponse })
  @ApiInvalidInput('question', 'must be a string')
  @ApiErrorResponse('NOT_FOUND', 'The order does not exist or is not visible to you.', {
    message: 'Order not found.',
  })
  @ApiErrorResponse('SERVICE_UNAVAILABLE', 'The database is busy or not reachable.', {
    message: 'The database is busy or not reachable. Nothing was saved, so you can try again.',
  })
  ask(@CurrentUser() user: AuthUser, @Body() body: QuestionDto): Promise<SupportResponse> {
    return this.support.ask(user, body);
  }
}
