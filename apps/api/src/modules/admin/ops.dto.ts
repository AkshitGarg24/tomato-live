import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { orderStatus } from '../../database/schema/orders';
import type { OrderStatus } from '../orders/orders.dto';

const ORDERS_EXAMPLE = Object.fromEntries(orderStatus.enumValues.map((status) => [status, 12]));

export class AssignTimesDto {
  @ApiProperty({ type: Number, nullable: true, example: 1.4 })
  p50!: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 6.2 })
  p95!: number | null;
}

/** All numbers except the riders are about orders of the last 24 hours. */
export class StatsResponse {
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'integer' },
    example: ORDERS_EXAMPLE,
  })
  orders_by_status!: Record<OrderStatus, number>;

  @ApiProperty({ type: 'integer', description: 'READY orders without a rider.' })
  waiting_orders!: number;

  @ApiProperty({
    description: 'From READY to the accept, with the time that riders need to decide. In seconds.',
  })
  time_to_assign_seconds!: AssignTimesDto;

  @ApiProperty({ type: 'integer' })
  expired_offers!: number;

  @ApiProperty({
    type: 'integer',
    nullable: true,
    description: 'Now. Null while Redis is not reachable.',
  })
  riders_online!: number | null;
}

export class RidersQuery {
  @ApiPropertyOptional({
    enum: ['true', 'false'],
    description: '"true" leaves out riders who are offline but still carry an order.',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  online?: 'true' | 'false';
}

export class RiderDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Asha' })
  name!: string;

  @ApiProperty({ type: 'integer', example: 2 })
  capacity!: number;

  @ApiProperty({ type: 'integer', example: 1 })
  active_orders!: number;

  @ApiProperty()
  online!: boolean;

  @ApiProperty({ type: Number, nullable: true, example: 12.97 })
  lat!: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 77.59 })
  lng!: number | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  last_seen_at!: string | null;
}

export class RidersResponse {
  @ApiProperty({ type: [RiderDto] })
  data!: RiderDto[];
}
