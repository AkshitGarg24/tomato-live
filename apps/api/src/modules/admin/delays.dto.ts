import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { isISO8601, IsOptional, ValidateBy } from 'class-validator';
import { type Page, PageQuery } from '../../common/pagination/page';
import { orderStatus } from '../../database/schema/orders';
import type { OrderStatus } from '../orders/orders.dto';
import { DELAY_REASONS } from '../support/delay-classifier';

export const SINCE_ISSUE = 'must be a time with a time zone, such as 2026-12-27T08:00:00Z';

// Without a time zone, the result would depend on the zone of the server.
const TIME_WITH_ZONE = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/;

// The strict check refuses days that do not exist. Date would turn February 31 into March 3.
const isTimeWithZone = (value: unknown) =>
  typeof value === 'string' && TIME_WITH_ZONE.test(value) && isISO8601(value, { strict: true });

export class DelaysQuery extends PageQuery {
  @ApiPropertyOptional({
    format: 'date-time',
    description:
      'Only orders that were created at this time or later. Default: 24 hours ago. Needs a time zone. ' +
      'In a URL, write the + of +05:30 as %2B.',
  })
  @IsOptional()
  @ValidateBy({
    name: 'isTimeWithZone',
    validator: { validate: isTimeWithZone, defaultMessage: () => `$property ${SINCE_ISSUE}` },
  })
  since?: string;
}

export class DelayDto {
  @ApiProperty({ format: 'uuid' })
  order_id!: string;

  @ApiProperty({ enum: orderStatus.enumValues })
  status!: OrderStatus;

  @ApiProperty({ format: 'uuid' })
  restaurant_id!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  rider_id!: string | null;

  @ApiProperty({ enum: DELAY_REASONS })
  reason_code!: string;

  @ApiProperty({
    type: 'integer',
    example: 9,
    description:
      'From the promised time until the delivery, the cancellation or now, rounded up. 0 for an order ' +
      'that is only expected to be late.',
  })
  minutes_past_promise!: number;

  @ApiProperty({ format: 'date-time' })
  promised_delivery_at!: string;

  @ApiProperty({ format: 'date-time' })
  created_at!: string;
}

export class DelaysResponse implements Page<DelayDto> {
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'integer' },
    example: { KITCHEN_DELAY: 3, RIDER_OFFLINE: 1 },
    description: 'The number of orders for each reason, on all pages together.',
  })
  counts!: Record<string, number>;

  @ApiProperty({ type: [DelayDto] })
  data!: DelayDto[];

  @ApiProperty({ type: String, nullable: true, description: 'Null on the last page.' })
  next_cursor!: string | null;
}
