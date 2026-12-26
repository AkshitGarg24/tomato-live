import { AppException } from '../../common/errors/app.exception';
import { toFields } from '../../common/fields';
import { createValidationPipe } from '../../common/pipes/validation.pipe';
import { isStorable } from '../../common/validation/is-text.decorator';
import { PAYMENT_SUCCEEDED, PaymentEventDto, WebhookEventDto } from './webhook.dto';

// Master plan §11.10 and §15.4.

const MAX_LEVELS = 32;

export interface WebhookEvent {
  id: string;
  type: string;
  /** Missing for every type other than payment.succeeded. */
  payment?: {
    /** The received text, which may be no UUID. */
    orderId: string;
    /** In rupees. */
    amount: number;
  };
  /** The complete event, with the fields that we do not know. */
  raw: unknown;
}

const validation = createValidationPipe();

/** Reads an event whose signature was already checked, or throws a VALIDATION_FAILED. */
export async function readEvent(rawBody: Uint8Array): Promise<WebhookEvent> {
  const raw = parseJson(rawBody);
  const { id, type, data } = toFields(raw);
  const event = { id: withoutNesting(id), type: withoutNesting(type) };

  if (type !== PAYMENT_SUCCEEDED) {
    const other = await validate(event, WebhookEventDto);
    return { id: other.id, type: other.type, raw };
  }

  const { order_id, amount } = toFields(data);
  const payment = await validate(
    { ...event, data: { order_id: withoutNesting(order_id), amount: withoutNesting(amount) } },
    PaymentEventDto,
  );
  checkStorable(raw);
  return {
    id: payment.id,
    type: payment.type,
    payment: { orderId: payment.data.order_id, amount: payment.data.amount },
    raw,
  };
}

function parseJson(rawBody: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody));
  } catch {
    throw new AppException('VALIDATION_FAILED', 'Request body is not valid JSON.');
  }
}

/**
 * Our fields are texts and numbers. An object or a list becomes null, which validation refuses.
 * class-transformer calls itself for every level, and would crash with thousands of them.
 */
function withoutNesting(value: unknown): unknown {
  return typeof value === 'object' ? null : value;
}

async function validate<T>(event: object, metatype: new () => T): Promise<T> {
  return (await validation.transform(event, { type: 'body', metatype })) as T;
}

/**
 * The whole event is stored as jsonb, so the fields that we do not know are checked too. A loop,
 * because a function that calls itself would crash with thousands of levels.
 */
function checkStorable(event: unknown): void {
  const open = [{ value: event, level: 1 }];
  for (let next = open.pop(); next; next = open.pop()) {
    const { value, level } = next;
    if (typeof value === 'string') checkText(value);
    if (typeof value !== 'object' || value === null) continue;

    if (level > MAX_LEVELS) {
      throw new AppException(
        'VALIDATION_FAILED',
        `The event must not have more than ${MAX_LEVELS} levels of objects and lists.`,
      );
    }
    const isList = Array.isArray(value);
    for (const [key, child] of Object.entries(value)) {
      if (!isList) checkText(key);
      open.push({ value: child, level: level + 1 });
    }
  }
}

function checkText(text: string): void {
  if (isStorable(text)) return;
  throw new AppException(
    'VALIDATION_FAILED',
    'The event must not contain a zero character or half of a Unicode character.',
  );
}
