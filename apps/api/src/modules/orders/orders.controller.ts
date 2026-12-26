import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { ApiNeedsToken } from '../../common/auth/api-needs-token.decorator';
import type { AuthUser } from '../../common/auth/auth-user';
import {
  ApiErrorResponse,
  ApiInvalidInput,
} from '../../common/errors/api-error-response.decorator';
import { IdParam } from '../../common/pipes/id-param.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { CreateOrderService } from './create-order.service';
import { NewOrderDto, parseNewOrder } from './new-order.dto';
import { OrderDto, OrdersQuery, OrdersResponse } from './orders.dto';
import { OrdersService } from './orders.service';

@ApiTags('Orders')
@ApiNeedsToken()
@Controller('api/orders')
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly createOrder: CreateOrderService,
  ) {}

  @Post()
  @Roles('customer')
  @ApiOperation({ summary: 'Create an order (customer)' })
  @ApiBody({ type: NewOrderDto })
  @ApiCreatedResponse({ type: OrderDto })
  @ApiInvalidInput('items[0].quantity', 'must not be less than 1')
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
  @ApiErrorResponse('SERVICE_UNAVAILABLE', 'The database is busy. Nothing was saved.', {
    message: 'The database is busy or not reachable. Nothing was saved, so you can try again.',
  })
  // Not a DTO: the global pipe would check the body before its variations are mapped.
  async create(@CurrentUser() { id }: AuthUser, @Body() body: unknown): Promise<OrderDto> {
    return this.createOrder.create(id, await parseNewOrder(body));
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
}
