import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, getSchemaPath, SwaggerModule } from '@nestjs/swagger';
import { ErrorResponse } from './common/errors/error-response.dto';

/** Serves the API documentation: /docs (web page) and /docs-json (OpenAPI document). */
export function setupSwagger(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle('Tomato Live API')
    .setDescription('Order dispatch and live tracking for food delivery.')
    .setVersion('1.0')
    .addBearerAuth()
    // Every endpoint reports errors in the same format.
    .addGlobalResponse({
      status: 'default',
      description: 'Error',
      schema: { $ref: getSchemaPath(ErrorResponse) },
    })
    .build();
  const document = SwaggerModule.createDocument(app, config, { extraModels: [ErrorResponse] });

  SwaggerModule.setup('docs', app, document, { raw: ['json'] });
}
