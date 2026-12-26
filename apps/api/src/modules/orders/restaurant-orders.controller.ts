import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { ApiNeedsToken } from '../../common/auth/api-needs-token.decorator';
import type { AuthUser } from '../../common/auth/auth-user';
import {
  ApiErrorResponse,
  ApiInvalidInput,
} from '../../common/errors/api-error-response.decorator';
import { IdParam } from '../../common/pipes/id-param.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { OrdersQuery, OrdersResponse } from './orders.dto';
import { OrdersService } from './orders.service';

@ApiTags('Orders')
@ApiNeedsToken()
@Controller('api/restaurants')
export class RestaurantOrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get(':id/orders')
  @Roles('restaurant', 'admin')
  @ApiOperation({ summary: 'The orders of a restaurant, newest first (its owner, or admin)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: OrdersResponse })
  @ApiInvalidInput('id', 'must be a UUID')
  @ApiErrorResponse('NOT_FOUND', 'The restaurant does not exist or belongs to someone else.', {
    message: 'Restaurant not found.',
  })
  list(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @Query() query: OrdersQuery,
  ): Promise<OrdersResponse> {
    return this.orders.listOfRestaurant(user, id, query);
  }
}
