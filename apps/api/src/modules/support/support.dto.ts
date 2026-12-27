import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Expose, Transform } from 'class-transformer';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import type { Fields } from '../../common/fields';
import { IsStorable } from '../../common/validation/is-text.decorator';
import { orderStatus } from '../../database/schema/orders';
import { supportInteractions } from '../../database/schema/support';
import { EtaDto, OrderStatus } from '../orders/orders.dto';
import { DELAY_REASONS } from './delay-classifier';

const MAX_QUESTION_LENGTH = 500;
const REASON_CODES = ['ON_TIME', ...DELAY_REASONS];
const MODES = supportInteractions.mode.enumValues;
const FALLBACK_REASONS = supportInteractions.fallbackReason.enumValues;

/**
 * The first of these fields that has a value, without spaces around it. Null and empty text count as
 * missing.
 */
function FirstOf(...names: string[]): PropertyDecorator {
  return applyDecorators(
    // Without it, the transformation would not run for a body that has only another name.
    Expose(),
    Transform(({ obj }: { obj: Fields }) =>
      names
        .map((name) => obj[name])
        .map((value) => (typeof value === 'string' ? value.trim() : value))
        .find((value) => value !== undefined && value !== null && value !== ''),
    ),
  );
}

export class QuestionDto {
  @ApiProperty({
    example: 'Where is my order?',
    minLength: 1,
    maxLength: MAX_QUESTION_LENGTH,
  })
  @FirstOf('question', 'message', 'query')
  @IsString()
  @MaxLength(MAX_QUESTION_LENGTH)
  @IsStorable()
  question!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Without it, the question is about your newest order that has not ended, otherwise about your ' +
      'newest one. An admin must send it.',
  })
  @FirstOf('order_id', 'orderId')
  @IsOptional()
  @IsUUID()
  order_id?: string;
}

export class DelayInfoDto {
  @ApiProperty()
  is_late!: boolean;

  @ApiProperty({ type: 'integer', example: 0, description: 'Rounded up. 0 if not late.' })
  minutes_late!: number;

  @ApiProperty({
    type: String,
    enum: REASON_CODES,
    nullable: true,
    description: 'Null for a cancelled order.',
  })
  reason_code!: string | null;
}

export class SupportResponse {
  @ApiProperty({ example: 'Your order is accepted and the restaurant is preparing it.' })
  answer!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  order_id!: string | null;

  @ApiProperty({ type: String, enum: orderStatus.enumValues, nullable: true })
  status!: OrderStatus | null;

  @ApiProperty({
    type: EtaDto,
    nullable: true,
    description: 'Null for a delivered or cancelled order.',
  })
  eta!: EtaDto | null;

  @ApiProperty({ type: DelayInfoDto, nullable: true })
  delay!: DelayInfoDto | null;

  @ApiProperty({
    type: [String],
    example: ['get_order'],
    description: 'The tools whose data the answer uses.',
  })
  sources!: string[];

  @ApiProperty({
    enum: MODES,
    description: 'llm: the AI model wrote the answer. fallback: our own code did.',
  })
  mode!: (typeof MODES)[number];

  @ApiProperty({
    type: String,
    enum: FALLBACK_REASONS,
    nullable: true,
    description:
      'Why the model did not write the answer. NO_ORDER: you have no order, so all other fields ' +
      'about it are null.',
  })
  fallback_reason!: (typeof FALLBACK_REASONS)[number] | null;
}
