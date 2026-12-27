import { NestExpressApplication } from '@nestjs/platform-express';
import { raw } from 'express';
import helmet from 'helmet';
import { Logger as NestLogger } from 'nestjs-pino';
import { Logger } from 'pino';
import { AppConfig } from './common/config/app-config';
import { ApiExceptionFilter } from './common/filters/api-exception.filter';
import { jsonParseError } from './common/filters/json-parse-error.middleware';
import { httpLogger } from './common/logger/logger';
import { HttpMetrics } from './common/metrics/http-metrics';
import { createValidationPipe } from './common/pipes/validation.pipe';
import { BEHIND_PROXY } from './common/rate-limit/client-address';
import { REQUEST_ID_HEADER, requestId } from './common/request-id/request-id.middleware';
import { closeConnectionsOnShutdown } from './common/shutdown/shutdown';
import { REPLAYED_HEADER } from './modules/orders/idempotency';
import { WEBHOOK_PATH } from './modules/payments/webhook.controller';
import { setupSwagger } from './swagger';
import { HELMET_OPTIONS, serveWeb } from './web';

const RATE_LIMIT_HEADERS = [
  'RateLimit-Limit',
  'RateLimit-Remaining',
  'RateLimit-Reset',
  'Retry-After',
];

/**
 * Everything that applies to all HTTP requests. The order matters: a request needs its id and its
 * log line before anything can fail. Must be called before app.init() or app.listen(), because Nest
 * adds its own middleware there.
 */
export function configureApp(app: NestExpressApplication, logger: Logger): void {
  const config = app.get(AppConfig);

  app.useLogger(app.get(NestLogger));
  app.set(BEHIND_PROXY, config.NODE_ENV === 'production');
  app.use(requestId);
  app.use(httpLogger(logger));
  app.use(app.get(HttpMetrics).measure);
  app.use(closeConnectionsOnShutdown(app.getHttpServer()));
  app.use(helmet(HELMET_OPTIONS));
  serveWeb(app);
  app.enableCors({
    origin: config.CORS_ORIGINS,
    exposedHeaders: [REQUEST_ID_HEADER, REPLAYED_HEADER, ...RATE_LIMIT_HEADERS],
  });
  // The signature of a webhook covers the bytes, so nothing may parse or unpack them. The JSON parser
  // skips a request whose body was already read.
  app.use(WEBHOOK_PATH, raw({ type: () => true, limit: '1mb', inflate: false }));
  app.useBodyParser('json', { limit: '100kb' });
  app.use(jsonParseError);
  app.useGlobalPipes(createValidationPipe());
  app.useGlobalFilters(new ApiExceptionFilter());
  setupSwagger(app);
}
