import { ApiProperty } from '@nestjs/swagger';

export type StoreStatus = 'up' | 'down';

const STORE_STATUS = { enum: ['up', 'down'], example: 'up' };

export class StoreChecks {
  @ApiProperty(STORE_STATUS)
  postgres!: StoreStatus;

  @ApiProperty(STORE_STATUS)
  redis!: StoreStatus;
}

export class LiveResponse {
  @ApiProperty({ example: 'ok' })
  status!: 'ok';
}

export class ReadyResponse extends LiveResponse {
  @ApiProperty({ type: StoreChecks })
  checks!: StoreChecks;
}
