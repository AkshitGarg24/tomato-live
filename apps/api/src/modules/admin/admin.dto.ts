import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import type { Role } from '../../common/auth/auth-user';
import { userRole } from '../../database/schema/actors';
import { RegisterDto } from '../auth/auth.dto';
import { NewRestaurantDto } from '../restaurants/restaurants.dto';

export class NewRiderDto {
  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 5, default: 2 })
  // Not @IsOptional(): it also accepts null, which Postgres refuses.
  @IsInt()
  @Min(1)
  @Max(5)
  capacity: number = 2;
}

export class NewUserDto extends RegisterDto {
  @ApiProperty({ enum: userRole.enumValues, example: 'restaurant' })
  @IsIn(userRole.enumValues)
  role!: Role;

  // With another role, both objects are ignored, so they are not checked either.
  @ApiPropertyOptional({ description: 'Required for the role "restaurant", otherwise ignored.' })
  @ValidateIf(({ role }: NewUserDto) => role === 'restaurant')
  @IsObject({ message: '$property must be an object with name, lat and lng' })
  @ValidateNested()
  @Type(() => NewRestaurantDto)
  restaurant?: NewRestaurantDto;

  @ApiPropertyOptional({ description: 'Only for the role "rider", otherwise ignored.' })
  @ValidateIf(({ role }: NewUserDto) => role === 'rider')
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => NewRiderDto)
  rider?: NewRiderDto;
}
