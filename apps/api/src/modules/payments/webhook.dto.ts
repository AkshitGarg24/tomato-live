import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsString, Length, Matches, ValidateBy, ValidateNested } from 'class-validator';
import { toPaise, toRupees } from '../../common/money';
import { IsStorable } from '../../common/validation/is-text.decorator';

export const PAYMENT_SUCCEEDED = 'payment.succeeded';

// The primary key of webhook_events cannot store very long texts.
const MAX_EVENT_ID_LENGTH = 255;
const MAX_TYPE_LENGTH = 100;
// The limit of the column payments.amount_paise.
const MAX_AMOUNT_PAISE = 2_147_483_647;

function IsNotBlank(): PropertyDecorator {
  return Matches(/\S/, { message: '$property must not be blank' });
}

/**
 * An amount in rupees that is at least 1 paisa after rounding. Not @IsPrice(): another amount than the
 * order's total is accepted and flagged (D26), also one with more decimals or above our highest price.
 */
function IsPaidAmount(): PropertyDecorator {
  return ValidateBy({
    name: 'isPaidAmount',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'number' && toPaise(value) >= 1 && toPaise(value) <= MAX_AMOUNT_PAISE,
      defaultMessage: () => `$property must be a number from 0.01 to ${toRupees(MAX_AMOUNT_PAISE)}`,
    },
  });
}

/** What every event needs, also one of an unknown type. */
export class WebhookEventDto {
  @ApiProperty({
    example: 'evt_1',
    minLength: 1,
    maxLength: MAX_EVENT_ID_LENGTH,
    description: 'Every id is processed once.',
  })
  @IsString()
  @Length(1, MAX_EVENT_ID_LENGTH)
  @IsNotBlank()
  @IsStorable()
  id!: string;

  @ApiProperty({
    example: PAYMENT_SUCCEEDED,
    minLength: 1,
    maxLength: MAX_TYPE_LENGTH,
    description: 'Events of any other type are ignored.',
  })
  @IsString()
  @Length(1, MAX_TYPE_LENGTH)
  @IsStorable()
  type!: string;
}

export class PaymentDataDto {
  @ApiProperty({
    format: 'uuid',
    description: 'A text that is not a UUID is treated like the id of an unknown order.',
  })
  @IsString()
  @IsNotBlank()
  @IsStorable()
  order_id!: string;

  @ApiProperty({
    example: 426,
    minimum: 0.01,
    maximum: toRupees(MAX_AMOUNT_PAISE),
    description:
      'In rupees, like the "total" of the order. Rounded to whole paise before the limits are checked.',
  })
  @IsPaidAmount()
  amount!: number;
}

/** The body of POST /api/payments/webhook. */
export class PaymentEventDto extends WebhookEventDto {
  @ApiProperty()
  @ValidateNested()
  @Type(() => PaymentDataDto)
  data!: PaymentDataDto;
}

export class WebhookResponse {
  @ApiProperty({ enum: [true] })
  received!: true;

  @ApiProperty({ enum: ['processed', 'ignored'] })
  result!: 'processed' | 'ignored';

  @ApiPropertyOptional({
    enum: ['ORDER_NOT_FOUND'],
    description: 'Only for a payment of an unknown order.',
  })
  reason?: 'ORDER_NOT_FOUND';
}
