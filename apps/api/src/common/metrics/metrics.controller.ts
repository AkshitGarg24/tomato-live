import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { Registry } from '@prometheus-io/client';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { HttpMetrics } from './http-metrics';
import { MetricsTokenGuard } from './metrics-token.guard';

@ApiTags('Platform')
@Controller('metrics')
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
  read(): Promise<string> {
    return this.metrics.registry.metrics();
  }
}
