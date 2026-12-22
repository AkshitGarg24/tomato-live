import { ApiProperty } from '@nestjs/swagger';
import { ERROR_STATUS, type ErrorCode } from './error-codes';

class ErrorBody {
  @ApiProperty({ enum: Object.keys(ERROR_STATUS), example: 'INVALID_TRANSITION' })
  code!: ErrorCode;

  @ApiProperty({ example: 'Cannot move order from PLACED to DELIVERED.' })
  message!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Depends on the code. For VALIDATION_FAILED, "fields" lists the first problems.',
    example: { from: 'PLACED', to: 'DELIVERED', allowed: ['CANCELLED'] },
  })
  details!: Record<string, unknown>;

  @ApiProperty({ description: 'Same value as the X-Request-Id response header.' })
  request_id!: string;

  @ApiProperty({ format: 'date-time', example: '2026-12-21T08:30:00.000Z' })
  timestamp!: string;
}

/** The body of every error response (master plan §10.2). */
export class ErrorResponse {
  @ApiProperty({ type: ErrorBody })
  error!: ErrorBody;
}
