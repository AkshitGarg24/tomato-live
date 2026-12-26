import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

/** The body of POST /api/mock-provider/pay. */
export class MockPaymentDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  order_id!: string;
}
