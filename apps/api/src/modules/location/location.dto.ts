import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNumber, IsOptional } from 'class-validator';
import { Fields, toFields } from '../../common/fields';
import { createValidationPipe } from '../../common/pipes/validation.pipe';
import { IsLat, IsLng, MAX_GEO_LAT } from '../../common/validation/is-coordinate.decorator';

const MAX_HEADING = 360;
const NUMBER = { message: '$property must be a number' };

/** The body of POST /api/riders/:id/location in its canonical shape. */
export class PingDto {
  @ApiProperty({
    example: 12.97,
    minimum: -MAX_GEO_LAT,
    maximum: MAX_GEO_LAT,
    description: '"latitude" is also accepted.',
  })
  @IsLat(MAX_GEO_LAT)
  lat!: number;

  @ApiProperty({
    example: 77.59,
    minimum: -180,
    maximum: 180,
    description: '"longitude" is also accepted.',
  })
  @IsLng()
  lng!: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 90,
    description: `In degrees, 0 to ${MAX_HEADING}. null and other numbers count as unknown.`,
  })
  @IsOptional()
  @IsNumber({}, NUMBER)
  heading?: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 6.2,
    description: 'In metres per second. null and negative numbers count as unknown.',
  })
  @IsOptional()
  @IsNumber({}, NUMBER)
  speed?: number;
}

export class PingResponse {
  @ApiProperty({ enum: [true] })
  accepted!: true;

  @ApiProperty({ enum: [true] })
  online!: true;

  @ApiProperty({ format: 'date-time', description: 'The time that was stored for this location.' })
  server_time!: string;
}

const validation = createValidationPipe();

/**
 * Maps all accepted variations of the body (§11.7) to the canonical shape and checks the result, or
 * throws a VALIDATION_FAILED. The global pipe cannot do it, because it would check the original body.
 */
export async function parsePing(body: unknown): Promise<PingDto> {
  const ping: unknown = await validation.transform(toCanonical(body), {
    type: 'body',
    metatype: PingDto,
  });
  return ping as PingDto;
}

function toCanonical(body: unknown): Fields {
  const { lat, latitude, lng, longitude, heading, speed } = toFields(body);
  return {
    lat: lat ?? latitude,
    lng: lng ?? longitude,
    heading: withoutUnknown(heading, MAX_HEADING),
    speed: withoutUnknown(speed, Number.MAX_VALUE),
  };
}

/** Phones send null or a number such as -1 when they do not know the value. */
function withoutUnknown(value: unknown, max: number): unknown {
  if (value === null) return undefined;
  return typeof value === 'number' && !(value >= 0 && value <= max) ? undefined : value;
}
