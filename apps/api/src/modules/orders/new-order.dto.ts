import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsObject,
  IsOptional,
  IsUUID,
  Max,
  Min,
  ValidateBy,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { createValidationPipe } from '../../common/pipes/validation.pipe';
import { IsLat, IsLng } from '../../common/validation/is-coordinate.decorator';
import { IsName, MAX_NAME_LENGTH } from '../../common/validation/is-name.decorator';
import { IsPrice, MAX_PRICE, MIN_PRICE } from '../../common/validation/is-price.decorator';
import { IsText } from '../../common/validation/is-text.decorator';

const MAX_LINES = 50;
const MAX_QUANTITY = 100;
const MAX_ADDRESS_LENGTH = 300;
const MAX_NOTES_LENGTH = 500;

/** An id in lowercase, as Postgres returns it. */
function IsId(message?: string): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.toLowerCase() : value,
    ),
    IsUUID(undefined, message ? { message } : undefined),
  );
}

function IsLineList(): PropertyDecorator {
  return ValidateBy({
    name: 'isLineList',
    validator: {
      validate: (value: unknown) =>
        Array.isArray(value) && value.length >= 1 && value.length <= MAX_LINES,
      defaultMessage: () => `$property must be a list of 1 to ${MAX_LINES} items`,
    },
  });
}

const isAdHoc = ({ menu_item_id, name, price }: NewOrderItemDto) =>
  menu_item_id === undefined && (name !== undefined || price !== undefined);

/** Either a menu item, or an item that the client describes by name and price. */
export class NewOrderItemDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @ValidateIf((item: NewOrderItemDto) => !isAdHoc(item))
  @IsId('$property must be a UUID, unless name and price are given')
  menu_item_id?: string;

  @ApiPropertyOptional({
    example: 'Masala Dosa',
    minLength: 1,
    maxLength: MAX_NAME_LENGTH,
    description: 'Only without "menu_item_id".',
  })
  @ValidateIf(isAdHoc)
  @IsName()
  name?: string;

  @ApiPropertyOptional({
    example: 99,
    minimum: MIN_PRICE,
    maximum: MAX_PRICE,
    description: 'In rupees. Only without "menu_item_id": menu prices come from the menu.',
  })
  @ValidateIf(isAdHoc)
  @IsPrice()
  price?: number;

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 1,
    maximum: MAX_QUANTITY,
    default: 1,
    description: '"qty" is also accepted.',
  })
  @IsInt()
  @Min(1)
  @Max(MAX_QUANTITY)
  quantity!: number;
}

const hasCoordinates = ({ lat, lng }: DeliveryDto) => lat !== undefined || lng !== undefined;

export class DeliveryDto {
  @ApiPropertyOptional({ example: 12.97, minimum: -90, maximum: 90 })
  @ValidateIf(hasCoordinates)
  @IsLat()
  lat?: number;

  @ApiPropertyOptional({ example: 77.59, minimum: -180, maximum: 180 })
  @ValidateIf(hasCoordinates)
  @IsLng()
  lng?: number;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: MAX_ADDRESS_LENGTH })
  @IsText(MAX_ADDRESS_LENGTH)
  address: string | null = null;
}

/** The body of POST /api/orders in its canonical shape. It has either items or a total. */
export class NewOrderDto {
  @ApiProperty({ format: 'uuid' })
  @IsId()
  restaurant_id!: string;

  @ApiPropertyOptional({ type: [NewOrderItemDto], minItems: 1, maxItems: MAX_LINES })
  @ValidateIf(({ total }: NewOrderDto) => total === undefined)
  @IsLineList()
  @ValidateNested()
  @Type(() => NewOrderItemDto)
  items?: NewOrderItemDto[];

  @ApiPropertyOptional({
    example: 250,
    minimum: MIN_PRICE,
    maximum: MAX_PRICE,
    description:
      'In rupees, without a delivery fee. Only used when "items" is missing, or contains neither ' +
      'menu items nor a price for each item. "amount" is also accepted.',
  })
  @IsOptional()
  @IsPrice()
  total?: number;

  @ApiPropertyOptional({
    description:
      "Without coordinates, the customer's default position is used. Also accepted: " +
      '"dropoff", "delivery_location", "delivery_lat" and "delivery_lng", "lat" and "lng". ' +
      'A location can also be a text, which is then the address.',
  })
  @IsOptional()
  @IsObject({ message: '$property must be an object with lat and lng' })
  @ValidateNested()
  @Type(() => DeliveryDto)
  delivery?: DeliveryDto;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: MAX_NOTES_LENGTH })
  @IsText(MAX_NOTES_LENGTH)
  notes: string | null = null;
}

const validation = createValidationPipe();

/**
 * Maps all accepted variations of the body (§11.3) to the canonical shape and checks the result, or
 * throws a VALIDATION_FAILED. The global pipe cannot do it, because it would check the original body.
 */
export async function parseNewOrder(body: unknown): Promise<NewOrderDto> {
  const order: unknown = await validation.transform(toCanonical(body), {
    type: 'body',
    metatype: NewOrderDto,
  });
  return order as NewOrderDto;
}

type Fields = Record<string, unknown>;

function toCanonical(body: unknown): Fields {
  const fields = toFields(body);
  const total = [fields.total, fields.amount].find((value) => !isAbsent(value));
  return {
    restaurant_id: fields.restaurant_id,
    ...(total !== undefined && needsTotal(fields.items) ? { total } : { items: toItems(fields) }),
    delivery: toDelivery(fields),
    notes: fields.notes,
  };
}

/** Whether the items are missing or have no complete prices, so that only a total can help (D17). */
function needsTotal(items: unknown): boolean {
  if (isAbsent(items)) return true;
  if (!Array.isArray(items)) return false;
  const lines = items.map(toFields);
  return (
    lines.every((line) => isNil(line.menu_item_id)) &&
    (lines.length === 0 || lines.some((line) => isNil(line.price)))
  );
}

function toItems({ items }: Fields): unknown {
  if (isAbsent(items)) return undefined;
  return Array.isArray(items) ? items.map(toItem) : items;
}

function toItem(item: unknown): Fields {
  const { menu_item_id, name, price, quantity, qty = 1 } = toFields(item);
  // null is not a missing quantity: it is refused, as in the other endpoints.
  const canonicalQuantity = quantity === undefined ? qty : quantity;
  return isNil(menu_item_id)
    ? { name: name ?? undefined, price: price ?? undefined, quantity: canonicalQuantity }
    : { menu_item_id, quantity: canonicalQuantity };
}

/**
 * The first location with coordinates gives the position. The address is the first one of this
 * location and of those without coordinates; other locations with coordinates are other places.
 */
function toDelivery(fields: Fields): unknown {
  const locations = [
    fields.delivery,
    fields.dropoff,
    fields.delivery_location,
    { lat: fields.delivery_lat, lng: fields.delivery_lng },
    { lat: fields.lat, lng: fields.lng },
  ].filter((location) => !isAbsent(location));

  let position: Fields | undefined;
  let address: unknown;
  for (const location of locations) {
    // Validation refuses it: the client meant some place, but not the default address.
    if (typeof location !== 'string' && !isFields(location)) return location;

    const place: Fields = typeof location === 'string' ? { address: location } : location;
    if (!isNil(place.lat) || !isNil(place.lng)) {
      if (position) continue;
      position = place;
    }
    if (!isBlank(place.address)) address ??= place.address;
  }

  if (!position && address === undefined) return undefined;
  return { lat: position?.lat ?? undefined, lng: position?.lng ?? undefined, address };
}

function isNil(value: unknown): boolean {
  return value === undefined || value === null;
}

function isAbsent(value: unknown): boolean {
  return isNil(value) || (isFields(value) && Object.keys(value).length === 0);
}

function isBlank(value: unknown): boolean {
  return isNil(value) || (typeof value === 'string' && value.trim() === '');
}

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Anything that is not an object has no fields, so validation reports the missing ones. */
function toFields(value: unknown): Fields {
  return isFields(value) ? value : {};
}
