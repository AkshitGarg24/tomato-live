import { ApiProperty } from '@nestjs/swagger';

class PickupDto {
  @ApiProperty({ example: 12.97 })
  lat!: number;

  @ApiProperty({ example: 77.59 })
  lng!: number;

  @ApiProperty({ example: 'Dosa Corner' })
  restaurant_name!: string;
}

class DropoffDto {
  @ApiProperty({ example: 12.98 })
  lat!: number;

  @ApiProperty({ example: 77.6 })
  lng!: number;
}

/** An open offer (§11.8). */
export class OfferDto {
  @ApiProperty({ format: 'uuid' })
  offer_id!: string;

  @ApiProperty({ format: 'uuid' })
  order_id!: string;

  @ApiProperty({ format: 'date-time' })
  expires_at!: string;

  @ApiProperty({ type: 'integer', example: 22, minimum: 1, description: 'Rounded up.' })
  expires_in_seconds!: number;

  @ApiProperty()
  pickup!: PickupDto;

  @ApiProperty()
  dropoff!: DropoffDto;

  @ApiProperty({
    type: 'integer',
    example: 850,
    description: 'From the rider to the restaurant when the offer was made, as a straight line.',
  })
  distance_to_pickup_m!: number;
}

export class OffersResponse {
  @ApiProperty({ type: [OfferDto] })
  offers!: OfferDto[];
}
