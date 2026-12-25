import { applyDecorators } from '@nestjs/common';
import { ApiExtraModels, ApiResponse, getSchemaPath } from '@nestjs/swagger';
import { ERROR_STATUS, ErrorCode } from './error-codes';
import { ErrorResponse } from './error-response.dto';

/** Documents one error of an endpoint in /docs. The code decides the status, as in AppException. */
export function ApiErrorResponse(
  code: ErrorCode,
  description: string,
  example: { message: string; details?: Record<string, unknown> },
): MethodDecorator & ClassDecorator {
  return applyDecorators(
    ApiExtraModels(ErrorResponse),
    ApiResponse({
      status: ERROR_STATUS[code],
      description: `${code}: ${description}`,
      // Not "type": errors are JSON even when the endpoint itself returns text.
      content: {
        'application/json': {
          schema: { $ref: getSchemaPath(ErrorResponse) },
          example: {
            error: {
              code,
              message: example.message,
              details: example.details ?? {},
              request_id: 'b3f1c2e0-5d3a-4c55-9a51-0c6f3f1f2a10',
              timestamp: '2026-12-21T08:30:00.000Z',
            },
          },
        },
      },
    }),
  );
}

/** Documents the 400 of an endpoint that checks its input, with one problem as the example. */
export function ApiInvalidInput(field: string, issue: string): MethodDecorator & ClassDecorator {
  return ApiErrorResponse('VALIDATION_FAILED', '"details.fields" lists the problems.', {
    message: 'Request validation failed.',
    details: { fields: [{ field, issue }] },
  });
}
