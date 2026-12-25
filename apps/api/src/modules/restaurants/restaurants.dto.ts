import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsInstance, IsNumber, IsOptional, IsPositive, Max } from 'class-validator';
import { parseNumber, toNumber } from '../../common/config/parsers';
import { Page, PageQuery } from '../../common/pagination/page';
import { IsLat, IsLng } from '../../common/validation/is-coordinate.decorator';
import { IsName, MAX_NAME_LENGTH } from '../../common/validation/is-name.decorator';
import { IsPrice, MAX_PRICE, MIN_PRICE } from '../../common/validation/is-price.decorator';

const MAX_RADIUS_KM = 50;

export class Point {
  constructor(
    readonly lat: number,
    readonly lng: number,
  ) {}
}

/** "12.97,77.59" becomes a Point. Any other value stays as it is, so that validation rejects it. */
function toPoint({ value }: { value: unknown }): unknown {
  if (typeof value !== 'string') return value;
  const [lat, lng, ...rest] = value.split(',').map((part) => parseNumber(part.trim()));
  const isValid =
    lat !== undefined &&
    lng !== undefined &&
    rest.length === 0 &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180;
  return isValid ? new Point(lat, lng) : value;
}

export class RestaurantsQuery extends PageQuery {
  @ApiPropertyOptional({
    type: String,
    example: '12.97,77.59',
    description: 'Latitude and longitude. Without it, all restaurants are listed.',
  })
  @IsOptional()
  @Transform(toPoint)
  @IsInstance(Point, {
    message: '$property must be a latitude and a longitude, such as 12.97,77.59',
  })
  near?: Point;

  @ApiPropertyOptional({
    minimum: 0,
    exclusiveMinimum: true,
    maximum: MAX_RADIUS_KM,
    default: 5,
    description: 'Only used together with "near", but always checked.',
  })
  @Transform(toNumber)
  @IsNumber()
  @IsPositive()
  @Max(MAX_RADIUS_KM)
  radius_km: number = 5;
}

export class RestaurantDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Dosa Corner' })
  name!: string;

  @ApiProperty({ example: 12.97 })
  lat!: number;

  @ApiProperty({ example: 77.59 })
  lng!: number;

  @ApiProperty()
  is_open!: boolean;

  @ApiProperty({ example: 15 })
  avg_prep_minutes!: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 1.27,
    description: 'Straight-line distance. Null without "near".',
  })
  distance_km!: number | null;
}

export class RestaurantsResponse implements Page<RestaurantDto> {
  @ApiProperty({ type: [RestaurantDto] })
  data!: RestaurantDto[];

  @ApiProperty({ type: String, nullable: true, description: 'Null on the last page.' })
  next_cursor!: string | null;
}

/** The restaurant in the body of POST /api/admin/users. */
export class NewRestaurantDto {
  @ApiProperty({ example: 'Dosa Corner', minLength: 1, maxLength: MAX_NAME_LENGTH })
  @IsName()
  name!: string;

  @ApiProperty({ example: 12.97, minimum: -90, maximum: 90 })
  @IsLat()
  lat!: number;

  @ApiProperty({ example: 77.59, minimum: -180, maximum: 180 })
  @IsLng()
  lng!: number;
}

export class NewMenuItemDto {
  @ApiProperty({ example: 'Masala Dosa', minLength: 1, maxLength: MAX_NAME_LENGTH })
  @IsName()
  name!: string;

  @ApiProperty({
    example: 199.5,
    minimum: MIN_PRICE,
    maximum: MAX_PRICE,
    description: 'In rupees, with at most 2 decimals.',
  })
  @IsPrice()
  price!: number;

  @ApiPropertyOptional({ default: true })
  @IsBoolean()
  is_available: boolean = true;
}

export class MenuItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Masala Dosa' })
  name!: string;

  @ApiProperty({ example: 199.5, description: 'In rupees.' })
  price!: number;

  @ApiProperty()
  is_available!: boolean;
}

export class MenuResponse {
  @ApiProperty({ format: 'uuid' })
  restaurant_id!: string;

  @ApiProperty({ type: [MenuItemDto] })
  items!: MenuItemDto[];
}
