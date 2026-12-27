import { Controller, Headers, type MessageEvent, Res, Sse, SseSignal } from '@nestjs/common';
import {
  ApiExtraModels,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { Observable } from 'rxjs';
import { ApiNeedsToken } from '../../common/auth/api-needs-token.decorator';
import type { AuthUser } from '../../common/auth/auth-user';
import {
  ApiErrorResponse,
  ApiInvalidInput,
} from '../../common/errors/api-error-response.decorator';
import { IdParam } from '../../common/pipes/id-param.decorator';
import { HighRateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import {
  AssignmentEventDto,
  DelayEventDto,
  DispatchEventDto,
  EndEventDto,
  EtaEventDto,
  LocationEventDto,
  SnapshotEventDto,
  StatusEventDto,
} from './tracking.dto';
import { TrackingService } from './tracking.service';

const LAST_EVENT_ID = 'Last-Event-ID';

// In characters. A client that does not read more than this is disconnected, and can connect again.
const MAX_WAITING_LENGTH = 1_000_000;

const EVENTS = [
  SnapshotEventDto,
  StatusEventDto,
  DispatchEventDto,
  AssignmentEventDto,
  LocationEventDto,
  EtaEventDto,
  DelayEventDto,
  EndEventDto,
];

@ApiTags('Orders')
@ApiNeedsToken()
@HighRateLimit()
@Controller('api/orders')
export class TrackingController {
  constructor(private readonly tracking: TrackingService) {}

  @Sse(':id/track', { maxPendingDataLength: MAX_WAITING_LENGTH })
  @ApiOperation({
    summary: 'Follow an order live (server-sent events)',
    description:
      'For everyone who may read the order. A new stream starts with "snapshot": the order and the ' +
      'position of its rider. Then "status", "dispatch" (the search for a rider), "assignment" (a ' +
      'rider has accepted), "location" (each new position of the rider, with the ETA), "eta" (the ' +
      'ETA has changed without a new position) and "delay" (the order is late, or late for another ' +
      'reason) follow. After "end", the order is delivered or cancelled and the server closes the ' +
      'connection: do not connect again. ' +
      'After a lost connection, send the id of the last event as Last-Event-ID, and you first get ' +
      'everything you have missed, and then a new "snapshot". A comment ": ping" comes every 15 s. The token is only accepted ' +
      'in the Authorization header, so use fetch or curl -N, not EventSource of the browser. ' +
      '"Try it out" on this page may show nothing before the stream ends.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiHeader({
    name: LAST_EVENT_ID,
    required: false,
    description: 'The id of the last event that you have received. An invalid one is ignored.',
    schema: { type: 'string', example: '1043' },
  })
  @ApiExtraModels(...EVENTS)
  @ApiOkResponse({
    description: 'A stream of events. These are the shapes of their "data".',
    content: {
      'text/event-stream': {
        schema: { oneOf: EVENTS.map((event) => ({ $ref: getSchemaPath(event) })) },
      },
    },
  })
  @ApiInvalidInput('id', 'must be a UUID')
  @ApiErrorResponse('NOT_FOUND', 'The order does not exist or is not visible to you.', {
    message: 'Order not found.',
  })
  @ApiErrorResponse(
    'SERVICE_UNAVAILABLE',
    'Redis or the database is not reachable or too busy, or the server is restarting.',
    { message: 'Live tracking is not available right now. You can try again.' },
  )
  track(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @Headers(LAST_EVENT_ID) lastEventId: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @SseSignal() signal: AbortSignal,
  ): Promise<Observable<MessageEvent>> {
    return this.tracking.open(user, id, { lastEventId: parseId(lastEventId), response, signal });
  }
}

/** Anything else is ignored, because a client could not repair it. */
function parseId(text: string | undefined): number | undefined {
  return text && /^\d{1,15}$/.test(text) && Number(text) > 0 ? Number(text) : undefined;
}
