import { ApiProperty } from '@nestjs/swagger';
import { dispatchStatus, orderStatus } from '../../database/schema/orders';
import { EtaDto, OrderDto, OrderRiderDto, type OrderStatus } from '../orders/orders.dto';
import { DELAY_REASONS, type DelayReason } from '../support/delay-classifier';

export class RiderLocationDto {
  @ApiProperty({ example: 12.9712 })
  lat!: number;

  @ApiProperty({ example: 77.5903 })
  lng!: number;

  @ApiProperty({ type: Number, nullable: true, example: 90, description: 'In degrees.' })
  heading!: number | null;

  @ApiProperty({ format: 'date-time', description: 'When the rider sent it.' })
  at!: string;
}

/** Event "snapshot". */
export class SnapshotEventDto extends OrderDto {
  @ApiProperty({ format: 'uuid' })
  order_id!: string;

  @ApiProperty({
    type: RiderLocationDto,
    nullable: true,
    description: 'Null without a rider or a known position, and for an order that has ended.',
  })
  rider_location!: RiderLocationDto | null;
}

class TrackingEventDto {
  @ApiProperty({ format: 'uuid' })
  order_id!: string;

  @ApiProperty({ format: 'date-time' })
  at!: string;
}

/** Event "status". */
export class StatusEventDto extends TrackingEventDto {
  @ApiProperty({ enum: orderStatus.enumValues })
  status!: OrderStatus;
}

/** Event "dispatch". */
export class DispatchEventDto extends TrackingEventDto {
  @ApiProperty({ enum: dispatchStatus.enumValues })
  dispatch_status!: (typeof dispatchStatus.enumValues)[number];

  @ApiProperty({ type: 'integer', example: 1, description: 'The number of offers so far.' })
  attempt!: number;
}

/** Event "assignment". */
export class AssignmentEventDto extends TrackingEventDto {
  @ApiProperty()
  rider!: OrderRiderDto;
}

/** Event "location". */
export class LocationEventDto extends RiderLocationDto {
  @ApiProperty({ format: 'uuid' })
  order_id!: string;

  @ApiProperty()
  eta!: EtaDto;
}

/** Event "eta". */
export class EtaEventDto extends TrackingEventDto {
  @ApiProperty()
  eta!: EtaDto;
}

/** Event "delay". */
export class DelayEventDto extends TrackingEventDto {
  @ApiProperty({ enum: DELAY_REASONS })
  reason_code!: DelayReason;
}

/** Event "end". */
export class EndEventDto extends TrackingEventDto {
  @ApiProperty({ enum: ['DELIVERED', 'CANCELLED'] })
  status!: OrderStatus;
}
