import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiAcceptedResponse, ApiBody, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { ApiNeedsToken } from '../../common/auth/api-needs-token.decorator';
import type { AuthUser } from '../../common/auth/auth-user';
import {
  ApiErrorResponse,
  ApiInvalidInput,
} from '../../common/errors/api-error-response.decorator';
import { AppException } from '../../common/errors/app.exception';
import { IdParam } from '../../common/pipes/id-param.decorator';
import { HighRateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { LocationMetrics } from './location-metrics';
import { parsePing, PingDto, PingResponse } from './location.dto';
import { LocationService } from './location.service';

@ApiTags('Riders')
@ApiNeedsToken()
@HighRateLimit()
@Controller('api/riders')
export class LocationController {
  constructor(
    private readonly location: LocationService,
    private readonly metrics: LocationMetrics,
  ) {}

  @Post(':id/location')
  @HttpCode(202)
  @Roles('rider')
  @ApiOperation({
    summary: 'Send your current location (rider)',
    description:
      'Send it every 5 seconds. A rider who is silent for 60 seconds goes offline and gets no new ' +
      'offers until the next location. The latest received location counts: "recorded_at" is ' +
      'accepted, but not used.',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'Your own id.' })
  @ApiBody({ type: PingDto })
  @ApiAcceptedResponse({ type: PingResponse })
  @ApiInvalidInput('lat', 'must be a number from -85 to 85')
  @ApiErrorResponse('NOT_FOUND', 'This is not your own id.', { message: 'Rider not found.' })
  @ApiErrorResponse('SERVICE_UNAVAILABLE', 'Redis is not reachable. Send the location again.', {
    message: 'Locations cannot be stored right now. You can send the location again.',
  })
  // Not a DTO: the global pipe would check the body before its variations are mapped.
  async ping(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @Body() body: unknown,
  ): Promise<PingResponse> {
    const ping = await parsePing(body);
    // The token alone decides who the rider is. A ping never asks Postgres.
    if (id !== user.id) throw new AppException('NOT_FOUND', 'Rider not found.');

    const { at } = await this.location.recordPing(id, ping);
    this.metrics.countPing();
    return { accepted: true, online: true, server_time: at.toISOString() };
  }
}
