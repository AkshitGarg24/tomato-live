import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Expose, Transform } from 'class-transformer';
import { IsIn, IsOptional } from 'class-validator';
import { Page, PageQuery } from '../../common/pagination/page';
import { IsText } from '../../common/validation/is-text.decorator';
import { dispatchStatus, orderStatus, paymentStatus } from '../../database/schema/orders';
import { DELAY_REASONS } from '../support/delay-classifier';
import { ETA_STAGES } from '../tracking/eta';

export type OrderStatus = (typeof orderStatus.enumValues)[number];

const ORDER_STATUSES = orderStatus.enumValues;
const MAX_REASON_LENGTH = 200;

/** Any other value stays as it is, so that validation rejects it. */
const toUpperCase = (value: unknown) => (typeof value === 'string' ? value.toUpperCase() : value);

export class OrdersQuery extends PageQuery {
  @ApiPropertyOptional({
    enum: ORDER_STATUSES,
    description: 'Only orders with this status. Lowercase is also accepted.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toUpperCase(value))
  @IsIn(ORDER_STATUSES)
  status?: OrderStatus;
}

export class StatusChangeDto {
  @ApiProperty({
    enum: ORDER_STATUSES,
    example: 'READY',
    description: 'Lowercase is also accepted, and "to" instead of "status".',
  })
  // Without it, the transformation would not run for a body that has only "to".
  @Expose()
  @Transform(({ value, obj }: { value: unknown; obj: { to?: unknown } }) =>
    toUpperCase(value ?? obj.to),
  )
  @IsIn(ORDER_STATUSES)
  status!: OrderStatus;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: MAX_REASON_LENGTH,
    description:
      'Only used for CANCELLED. Default: who cancelled, such as "CANCELLED_BY_CUSTOMER".',
  })
  @IsText(MAX_REASON_LENGTH)
  reason: string | null = null;
}

export class OrderItemDto {
  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Null for an item that is not on the menu.',
  })
  menu_item_id!: string | null;

  @ApiProperty({ example: 'Masala Dosa' })
  name!: string;

  @ApiProperty({ type: 'integer', example: 2 })
  quantity!: number;

  @ApiProperty({ example: 199, description: 'In rupees.' })
  unit_price!: number;
}

export class PricingDto {
  @ApiProperty({ example: 398 })
  subtotal!: number;

  @ApiProperty({ example: 28 })
  delivery_fee!: number;

  @ApiProperty({ example: 426 })
  total!: number;
}

export class PickupDto {
  @ApiProperty({ example: 12.97 })
  lat!: number;

  @ApiProperty({ example: 77.59 })
  lng!: number;
}

export class DropoffDto extends PickupDto {
  @ApiProperty({ type: String, nullable: true })
  address!: string | null;
}

export class EtaDto {
  @ApiProperty({ format: 'date-time' })
  eta_at!: string;

  @ApiProperty({ type: 'integer', example: 1_140 })
  eta_seconds!: number;

  @ApiProperty({
    enum: ETA_STAGES,
    description:
      'BEFORE_ASSIGNMENT: no rider yet. TO_RESTAURANT: a rider has accepted. TO_CUSTOMER: picked up.',
  })
  stage!: (typeof ETA_STAGES)[number];
}

export class OrderRiderDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Asha' })
  name!: string;

  @ApiProperty({ example: 'bike' })
  vehicle!: string;
}

export class TimelineEntryDto {
  @ApiProperty({ example: 'ORDER_PLACED' })
  type!: string;

  @ApiPropertyOptional({
    enum: ORDER_STATUSES,
    description: 'The new status. Only for the type STATUS_CHANGED.',
  })
  status?: OrderStatus;

  @ApiProperty({ format: 'date-time' })
  at!: string;
}

/** The Order JSON (§10.5). */
export class OrderDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: ORDER_STATUSES })
  status!: OrderStatus;

  @ApiProperty({ example: 426, description: 'In rupees.' })
  total!: number;

  @ApiProperty({ example: 'INR' })
  currency!: string;

  @ApiProperty({ enum: paymentStatus.enumValues })
  payment_status!: (typeof paymentStatus.enumValues)[number];

  @ApiProperty({ enum: dispatchStatus.enumValues })
  dispatch_status!: (typeof dispatchStatus.enumValues)[number];

  @ApiProperty({ format: 'uuid' })
  customer_id!: string;

  @ApiProperty({ format: 'uuid' })
  restaurant_id!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  rider_id!: string | null;

  @ApiProperty({ type: [OrderItemDto] })
  items!: OrderItemDto[];

  @ApiProperty({ description: 'In rupees.' })
  pricing!: PricingDto;

  @ApiProperty()
  pickup!: PickupDto;

  @ApiProperty()
  dropoff!: DropoffDto;

  @ApiProperty({ type: String, nullable: true })
  notes!: string | null;

  @ApiProperty({
    type: EtaDto,
    nullable: true,
    description: 'When the order will probably arrive. Null for a delivered or cancelled order.',
  })
  eta!: EtaDto | null;

  @ApiProperty({ format: 'date-time', description: 'Fixed when the order is created.' })
  promised_delivery_at!: string;

  @ApiProperty({ description: 'Whether the order arrives, or arrived, after the promised time.' })
  is_late!: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      `Only for a late order: ${DELAY_REASONS.join(', ')}. Checked every 30 seconds, so it can be ` +
      'null for a moment although "is_late" is true.',
  })
  delay_reason!: string | null;

  @ApiProperty({ type: OrderRiderDto, nullable: true })
  rider!: OrderRiderDto | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'The reason from the request. From the system: "PAYMENT_TIMEOUT" (unpaid for 15 minutes) or ' +
      '"NO_RIDER_AVAILABLE" (READY without a rider for 30 minutes).',
  })
  cancel_reason!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '"customer", "restaurant", "admin" or "system".',
  })
  cancelled_by!: string | null;

  @ApiProperty({ type: [TimelineEntryDto], description: 'Oldest first.' })
  timeline!: TimelineEntryDto[];

  @ApiProperty({ format: 'date-time' })
  created_at!: string;

  @ApiProperty({ format: 'date-time' })
  updated_at!: string;
}

export class OrdersResponse implements Page<OrderDto> {
  @ApiProperty({ type: [OrderDto] })
  data!: OrderDto[];

  @ApiProperty({ type: String, nullable: true, description: 'Null on the last page.' })
  next_cursor!: string | null;
}
