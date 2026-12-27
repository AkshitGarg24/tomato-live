import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiCreatedResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/auth/public.decorator';
import {
  ApiErrorResponse,
  ApiInvalidInput,
} from '../../common/errors/api-error-response.decorator';
import { NoRateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { ActorsResponse, NewActorsDto } from './eval.dto';
import { EvalEnabledGuard } from './eval-enabled.guard';
import { EvalService } from './eval.service';

/** For the judges' tests. Public, because the tests have no token before the first call. */
@ApiTags('Eval')
@NoRateLimit()
@Controller('api/eval')
@Public()
@UseGuards(EvalEnabledGuard)
export class EvalController {
  constructor(private readonly evalService: EvalService) {}

  @Post('actors')
  @ApiOperation({
    summary: 'Create riders (online), restaurants (with a menu) and customers',
    description:
      'Riders are online when they are created. A rider who sends no location for 60 seconds goes ' +
      'offline and gets no new offers until the next location.',
  })
  @ApiCreatedResponse({ type: ActorsResponse })
  @ApiInvalidInput('riders', 'must not be greater than 500')
  @ApiErrorResponse('EVAL_DISABLED', 'EVAL_HOOKS_ENABLED is not true on this server.', {
    message: 'Eval hooks are turned off on this server.',
  })
  createActors(@Body() body: NewActorsDto): Promise<ActorsResponse> {
    return this.evalService.createActors(body);
  }
}
