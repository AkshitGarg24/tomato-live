import { ApiProperty, PickType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsString, Length } from 'class-validator';
import { userRole } from '../../database/schema/actors';
import type { Role } from '../../common/auth/auth-user';
import { IsName, MAX_NAME_LENGTH } from '../../common/validation/is-name.decorator';

/** Postgres accepts only lowercase emails (D38). */
function normalizeEmail({ value }: { value: unknown }): unknown {
  if (typeof value !== 'string') return value;
  // Half of a Unicode pair, such as "\ud800", makes @IsEmail() throw. Null is refused with a 400.
  return /\p{Surrogate}/u.test(value) ? null : value.trim().toLowerCase();
}

export class LoginDto {
  @ApiProperty({ example: 'asha@example.com', description: 'Capital letters do not matter.' })
  @Transform(normalizeEmail)
  @IsEmail()
  email!: string;

  // No length rule: a password that is too short is a wrong password (401).
  @ApiProperty({ example: 'correct-horse-battery' })
  @IsString()
  @IsNotEmpty()
  password!: string;
}

export class RegisterDto extends PickType(LoginDto, ['email']) {
  @ApiProperty({ example: 'correct-horse-battery', minLength: 8, maxLength: 128 })
  @IsString()
  @Length(8, 128)
  password!: string;

  @ApiProperty({ example: 'Asha Rao', minLength: 1, maxLength: MAX_NAME_LENGTH })
  @IsName()
  name!: string;
}

export class UserDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'asha@example.com' })
  email!: string;

  @ApiProperty({ example: 'Asha Rao' })
  name!: string;

  @ApiProperty({ enum: userRole.enumValues, example: 'customer' })
  role!: Role;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    example: null,
    description: 'Only for the role "restaurant".',
  })
  restaurant_id!: string | null;

  @ApiProperty({ format: 'date-time', example: '2026-12-21T08:30:00.000Z' })
  created_at!: string;
}

export class UserResponse {
  @ApiProperty({ type: UserDto })
  user!: UserDto;
}

export class RegisterResponse extends UserResponse {
  @ApiProperty({ description: 'Send it as "Authorization: Bearer <token>".' })
  token!: string;
}

export class LoginResponse extends RegisterResponse {
  @ApiProperty({ example: 86_400, description: 'Lifetime of the token in seconds.' })
  expires_in!: number;
}
