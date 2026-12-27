import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  Max,
  Min,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { IsPassword } from '../validation/is-password.decorator';
import { normalizeEmail } from '../validation/normalize-email';
import { IsIncreasing } from './is-increasing.decorator';
import { toBoolean, toList, toNumber, toNumberList } from './parsers';

const POSITIVE_INTEGER = { message: '$property must be a positive whole number' };
const PORT_RANGE = { message: '$property must be a whole number from 1 to 65535' };
const RADII = { message: '$property must be positive numbers in increasing order, such as 2,4,7' };

/**
 * All settings of the app (master plan §24). Property names equal the environment variable names.
 * A property without a default value and without @IsOptional() is required.
 */
export class AppConfig {
  @IsIn(['development', 'test', 'production'])
  NODE_ENV: 'development' | 'test' | 'production' = 'development';

  @Transform(toNumber)
  @IsInt(PORT_RANGE)
  @Min(1, PORT_RANGE)
  @Max(65535, PORT_RANGE)
  PORT: number = 3000;

  @IsIn(['api', 'worker', 'all'])
  PROCESS_ROLE: 'api' | 'worker' | 'all' = 'all';

  @Matches(/^postgres(ql)?:\/\/\S+$/, { message: '$property must start with postgres://' })
  DATABASE_URL!: string;

  @Matches(/^rediss?:\/\/\S+$/, { message: '$property must start with redis:// or rediss://' })
  REDIS_URL!: string;

  @MinLength(32, { message: '$property must be at least 32 characters long' })
  JWT_SECRET!: string;

  // The unit is required: the JWT library would read a plain "3600" as milliseconds.
  @Matches(/^[1-9]\d*[smhd]$/, {
    message: '$property must be a number followed by s, m, h or d, such as 24h',
  })
  JWT_EXPIRES_IN: string = '24h';

  // The first admin, created by migrate.ts. loadConfig() checks that both or neither are set.
  @IsOptional()
  @Transform(normalizeEmail)
  @IsEmail()
  ADMIN_EMAIL?: string;

  @IsOptional()
  @IsPassword()
  ADMIN_PASSWORD?: string;

  @IsString()
  @IsNotEmpty()
  WEBHOOK_SECRET!: string;

  @Transform(toNumber)
  @IsInt(POSITIVE_INTEGER)
  @IsPositive(POSITIVE_INTEGER)
  WEBHOOK_TOLERANCE_SECONDS: number = 300;

  @Transform(toBoolean)
  @IsBoolean({ message: '$property must be true or false' })
  EVAL_HOOKS_ENABLED: boolean = false;

  @IsOptional()
  @IsString()
  GEMINI_API_KEY?: string;

  @IsString()
  GEMINI_MODEL: string = 'gemini-3.5-flash-lite';

  @Transform(toNumber)
  @IsInt(POSITIVE_INTEGER)
  @IsPositive(POSITIVE_INTEGER)
  OFFER_TIMEOUT_SECONDS: number = 30;

  @Transform(toNumber)
  @IsInt(POSITIVE_INTEGER)
  @IsPositive(POSITIVE_INTEGER)
  RIDER_OFFLINE_SECONDS: number = 60;

  @Transform(toNumberList)
  @IsNumber({}, { each: true, ...RADII })
  @IsPositive({ each: true, ...RADII })
  @IsIncreasing(RADII)
  DISPATCH_RADII_KM: number[] = [2, 4, 7];

  @Transform(toNumber)
  @IsInt(POSITIVE_INTEGER)
  @IsPositive(POSITIVE_INTEGER)
  UNPAID_ORDER_TIMEOUT_MINUTES: number = 15;

  @Transform(toNumber)
  @IsInt(POSITIVE_INTEGER)
  @IsPositive(POSITIVE_INTEGER)
  WORKER_CONCURRENCY: number = 20;

  // Browsers send an origin without a path or a trailing slash, so neither would ever match.
  @Transform(toList)
  @Matches(/^https?:\/\/[^\s/]+$/, {
    each: true,
    message:
      '$property must be a list such as https://a.com,https://b.com (no path or final slash)',
  })
  CORS_ORIGINS: string[] = [];

  @IsOptional()
  @IsString()
  METRICS_TOKEN?: string;
}
