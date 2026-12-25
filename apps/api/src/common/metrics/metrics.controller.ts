import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { Registry } from '@prometheus-io/client';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/public.decorator';
import { ApiErrorResponse } from '../errors/api-error-response.decorator';
import { HttpMetrics } from './http-metrics';
import { MetricsTokenGuard } from './metrics-token.guard';

@ApiTags('Platform')
@Controller('metrics')
// No user token: MetricsTokenGuard protects this endpoint.
@Public()
@UseGuards(MetricsTokenGuard)
export class MetricsController {
  constructor(private readonly metrics: HttpMetrics) {}

  @Get()
  @Header('Content-Type', Registry.PROMETHEUS_CONTENT_TYPE)
  @ApiOperation({
    summary: 'Prometheus metrics',
    description: 'Needs "Authorization: Bearer <METRICS_TOKEN>" if that variable is set.',
  })
  @ApiProduces('text/plain')
  @ApiOkResponse({ description: 'Metrics in the Prometheus text format', type: String })
  @ApiErrorResponse('UNAUTHENTICATED', 'METRICS_TOKEN is set, and the token is missing or wrong.', {
    message: 'A valid metrics token is required.',
  })
  read(): Promise<string> {
    return this.metrics.registry.metrics();
  }
}
