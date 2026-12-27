import { ApiProperty } from '@nestjs/swagger';

export const AUDIT_CHECKS = [
  'no_double_assignment',
  'rider_matches_accepted_offer',
  'no_rider_over_capacity',
  'no_rider_over_capacity_recounted',
  'rider_load_is_correct',
  'one_pending_offer_per_order',
  'no_late_accept',
  'one_order_per_idempotency_key',
  'delivered_orders_have_a_rider',
  'webhook_events_processed_once',
] as const;

export type AuditCheckName = (typeof AUDIT_CHECKS)[number];

export class AuditCheckDto {
  @ApiProperty({ enum: AUDIT_CHECKS })
  name!: AuditCheckName;

  @ApiProperty()
  ok!: boolean;

  @ApiProperty({
    type: 'integer',
    example: 0,
    description: 'The number of orders, riders, offers, keys or events that break the rule.',
  })
  violations!: number;
}

export class AuditResponse {
  @ApiProperty({ description: 'Whether all checks passed.' })
  ok!: boolean;

  @ApiProperty({ format: 'date-time' })
  checked_at!: string;

  @ApiProperty({ type: [AuditCheckDto] })
  checks!: AuditCheckDto[];
}
