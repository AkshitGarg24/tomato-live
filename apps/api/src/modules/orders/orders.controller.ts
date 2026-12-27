import { Body, Controller, Get, HttpCode, Post, Query, Res } from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { ApiNeedsToken } from '../../common/auth/api-needs-token.decorator';
import type { AuthUser } from '../../common/auth/auth-user';
import {
  ApiErrorResponse,
  ApiInvalidInput,
} from '../../common/errors/api-error-response.decorator';
import { IdParam } from '../../common/pipes/id-param.decorator';
import { HighRateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { CreateOrderService } from './create-order.service';
import { REPLAYED_HEADER } from './idempotency';
import { IdempotencyKey, KEY_HEADER, MAX_KEY_LENGTH } from './idempotency-key.decorator';
import { NewOrderDto, parseNewOrder } from './new-order.dto';
import { OrderStatusService } from './order-status.service';
import { OrderDto, OrdersQuery, OrdersResponse, StatusChangeDto } from './orders.dto';
import { OrdersService } from './orders.service';

@ApiTags('Orders')
@ApiNeedsToken()
@HighRateLimit()
@Controller('api/orders')
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly createOrder: CreateOrderService,
    private readonly orderStatus: OrderStatusService,
  ) {}

  @Post()
  @Roles('customer')
  @ApiOperation({ summary: 'Create an order (customer)' })
  @ApiHeader({
    name: KEY_HEADER,
    required: false,
    description:
      'A text that you choose, new for every order. When you repeat a request with the same key and ' +
      'the same body, you get the first response again, and no second order.',
    schema: { type: 'string', minLength: 1, maxLength: MAX_KEY_LENGTH },
  })
  @ApiBody({ type: NewOrderDto })
  @ApiCreatedResponse({
    type: OrderDto,
    headers: {
      [REPLAYED_HEADER]: {
        description: `Only for a repeated ${KEY_HEADER}: this is the stored first response.`,
        schema: { type: 'string', enum: ['true'] },
      },
    },
  })
  @ApiInvalidInput('items[0].quantity', 'must not be less than 1')
  @ApiErrorResponse(
    'UNAUTHENTICATED',
    'The token is missing, invalid or expired, or its user no longer exists.',
    { message: 'A valid access token is required.' },
  )
  @ApiErrorResponse('NOT_FOUND', 'The restaurant does not exist.', {
    message: 'Restaurant not found.',
  })
  @ApiErrorResponse('UNKNOWN_MENU_ITEM', 'The reason is NOT_ON_MENU or UNAVAILABLE.', {
    message: 'Some items are not on the menu of this restaurant or not available now.',
    details: {
      items: [{ menu_item_id: '7c1e0f5a-3b1d-4a52-9d0e-2f6b8c4d1e90', reason: 'UNAVAILABLE' }],
    },
  })
  @ApiErrorResponse('RESTAURANT_CLOSED', 'The restaurant is not taking orders now.', {
    message: 'The restaurant is not taking orders now.',
  })
  @ApiErrorResponse('IDEMPOTENCY_KEY_REUSED', 'You used this key for a different body before.', {
    message: 'This Idempotency-Key was already used for another order. Use a new key.',
  })
  @ApiErrorResponse('SERVICE_UNAVAILABLE', 'The database is busy. Nothing was saved.', {
    message: 'The database is busy or not reachable. Nothing was saved, so you can try again.',
  })
  // Not a DTO: the global pipe would check the body before its variations are mapped.
  async create(
    @CurrentUser() { id }: AuthUser,
    @Body() body: unknown,
    @IdempotencyKey() key: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<OrderDto> {
    const { order, isReplay } = await this.createOrder.create(id, await parseNewOrder(body), key);
    if (isReplay) response.set(REPLAYED_HEADER, 'true');
    return order;
  }

  @Get()
  @ApiOperation({ summary: 'Your orders, newest first (admin: all orders)' })
  @ApiOkResponse({ type: OrdersResponse })
  @ApiInvalidInput('limit', 'must not be greater than 100')
  list(@CurrentUser() user: AuthUser, @Query() query: OrdersQuery): Promise<OrdersResponse> {
    return this.orders.list(user, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One order. A rider also sees an order that is offered to them' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: OrderDto })
  @ApiInvalidInput('id', 'must be a UUID')
  @ApiErrorResponse('NOT_FOUND', 'The order does not exist or is not visible to you.', {
    message: 'Order not found.',
  })
  get(@CurrentUser() user: AuthUser, @IdParam() id: string): Promise<OrderDto> {
    return this.orders.getVisible(user, id);
  }

  @Post(':id/status')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Change the status of an order',
    description:
      'READY: restaurant. PICKED_UP, DELIVERED: assigned rider. CANCELLED: customer and restaurant ' +
      'until the order is READY. An admin may do all of these, and cancel until the order is ' +
      'DELIVERED. ACCEPTED is set by the payment. Requesting the current status changes nothing, ' +
      'except PLACED, which nobody can request. The system cancels an order that is unpaid for 15 ' +
      'minutes, or READY without a rider for 30 minutes, which is then refunded.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: OrderDto })
  @ApiInvalidInput('reason', 'must be shorter than or equal to 200 characters')
  // Not @Roles(): which roles are refused depends on the requested status.
  @ApiErrorResponse('FORBIDDEN', 'Your role may never request this status.', {
    message: 'Your role is not allowed to request this status.',
  })
  @ApiErrorResponse('NOT_FOUND', 'The order does not exist or is not visible to you.', {
    message: 'Order not found.',
  })
  // The first of these four is the example in the documentation.
  @ApiErrorResponse('INVALID_TRANSITION', '"details.allowed" lists what you can request now.', {
    message: 'Cannot move order from PLACED to DELIVERED.',
    details: { from: 'PLACED', to: 'DELIVERED', allowed: ['CANCELLED'] },
  })
  @ApiErrorResponse('PAYMENT_REQUIRED', 'ACCEPTED was requested before the payment.', {
    message: 'The order is accepted when its payment succeeds.',
    details: { from: 'PLACED', to: 'ACCEPTED' },
  })
  @ApiErrorResponse('RIDER_NOT_ASSIGNED', 'PICKED_UP was requested before a rider accepted.', {
    message: 'No rider is assigned to this order yet.',
    details: { from: 'READY', to: 'PICKED_UP' },
  })
  @ApiErrorResponse('CANCELLATION_NOT_ALLOWED', 'It is too late for your role to cancel.', {
    message: 'You cannot cancel an order that is READY.',
    details: { from: 'READY', to: 'CANCELLED' },
  })
  @ApiErrorResponse('SERVICE_UNAVAILABLE', 'The database is busy. Nothing was saved.', {
    message: 'The database is busy or not reachable. Nothing was saved, so you can try again.',
  })
  changeStatus(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @Body() body: StatusChangeDto,
  ): Promise<OrderDto> {
    return this.orderStatus.change(user, id, body);
  }
}
