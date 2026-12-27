import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/auth/public.decorator';
import { ApiErrorResponse } from '../common/errors/api-error-response.decorator';
import { AppException } from '../common/errors/app.exception';
import { LiveResponse, ReadyResponse } from './health-response.dto';
import { NoRateLimit } from '../common/rate-limit/rate-limit.decorator';
import { HealthService } from './health.service';

@ApiTags('Platform')
@NoRateLimit()
@Controller('health')
@Public()
export class HealthController {
  constructor(private readonly health: HealthService) {}

  // Checks no store: the hosting platform restarts the app when this fails, and a restart does not
  // repair Postgres or Redis.
  @Get('live')
  @ApiOperation({ summary: 'The process is running' })
  @ApiOkResponse({ type: LiveResponse })
  live(): LiveResponse {
    return { status: 'ok' };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Postgres and Redis are reachable, otherwise 503 SERVICE_UNAVAILABLE' })
  @ApiOkResponse({ type: ReadyResponse })
  @ApiErrorResponse('SERVICE_UNAVAILABLE', '"details.checks" shows the status of each store.', {
    message: 'Not reachable: redis.',
    details: { checks: { postgres: 'up', redis: 'down' } },
  })
  async ready(): Promise<ReadyResponse> {
    const checks = await this.health.checkStores();
    const down = Object.entries(checks)
      .filter(([, status]) => status === 'down')
      .map(([store]) => store);

    if (down.length > 0) {
      throw new AppException('SERVICE_UNAVAILABLE', `Not reachable: ${down.join(', ')}.`, {
        checks,
      });
    }
    return { status: 'ok', checks };
  }
}
