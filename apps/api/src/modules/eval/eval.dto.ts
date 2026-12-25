import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsObject, Max, Min, ValidateNested } from 'class-validator';
import { IsLat, IsLng } from '../../common/validation/is-coordinate.decorator';

const MAX_COUNT = 500;
// Redis GEO stores no positions beyond about 85.05 degrees, and actors are up to 3 km away.
const MAX_LAT = 85;

/** Not @IsOptional(): a missing count is 0 through the default value, but null is refused. */
function IsCount(): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: MAX_COUNT, default: 0 }),
    IsInt(),
    Min(0),
    Max(MAX_COUNT),
  );
}

export class NearDto {
  @ApiProperty({ example: 12.97, minimum: -MAX_LAT, maximum: MAX_LAT })
  @IsLat(MAX_LAT)
  lat!: number;

  @ApiProperty({ example: 77.59, minimum: -180, maximum: 180 })
  @IsLng()
  lng!: number;
}

export class NewActorsDto {
  @IsCount()
  riders: number = 0;

  @IsCount()
  restaurants: number = 0;

  @IsCount()
  customers: number = 0;

  @ApiProperty({ description: 'Riders and restaurants are within 2 km, customers within 3 km.' })
  @IsObject({ message: '$property must be an object with lat and lng' })
  @ValidateNested()
  @Type(() => NearDto)
  near!: NearDto;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 5, default: 2 })
  @IsInt()
  @Min(1)
  @Max(5)
  rider_capacity: number = 2;
}

export class ActorDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ description: 'Access token, valid for 24 hours by default (JWT_EXPIRES_IN).' })
  token!: string;
}

export class RiderActorDto extends ActorDto {
  @ApiProperty({ example: 2 })
  capacity!: number;
}

export class ActorsResponse {
  @ApiProperty({ type: [RiderActorDto] })
  riders!: RiderActorDto[];

  @ApiProperty({ type: [ActorDto], description: 'The token belongs to the owner.' })
  restaurants!: ActorDto[];

  @ApiProperty({ type: [ActorDto] })
  customers!: ActorDto[];
}
