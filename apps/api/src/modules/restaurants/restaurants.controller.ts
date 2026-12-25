import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import {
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
import {
  MenuItemDto,
  MenuResponse,
  NewMenuItemDto,
  RestaurantsQuery,
  RestaurantsResponse,
} from './restaurants.dto';
import { RestaurantsService } from './restaurants.service';

@ApiTags('Restaurants')
@ApiNeedsToken()
@Controller('api/restaurants')
export class RestaurantsController {
  constructor(private readonly restaurants: RestaurantsService) {}

  @Get()
  @ApiOperation({ summary: 'Restaurants near a place, nearest first' })
  @ApiOkResponse({ type: RestaurantsResponse })
  @ApiInvalidInput('radius_km', 'must not be greater than 50')
  list(@Query() query: RestaurantsQuery): Promise<RestaurantsResponse> {
    return this.restaurants.list(query);
  }

  @Get(':id/menu')
  @ApiOperation({ summary: 'The menu of a restaurant' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: MenuResponse })
  @ApiInvalidInput('id', 'must be a UUID')
  @ApiErrorResponse('NOT_FOUND', 'The restaurant does not exist.', {
    message: 'Restaurant not found.',
  })
  getMenu(@IdParam() id: string): Promise<MenuResponse> {
    return this.restaurants.getMenu(id);
  }

  @Post(':id/menu-items')
  @Roles('restaurant', 'admin')
  @ApiOperation({ summary: 'Add an item to a menu (owner of the restaurant, or admin)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiCreatedResponse({ type: MenuItemDto })
  @ApiInvalidInput('price', 'must be a number from 0.01 to 100000 with at most 2 decimals')
  @ApiErrorResponse('NOT_FOUND', 'The restaurant does not exist or belongs to someone else.', {
    message: 'Restaurant not found.',
  })
  addMenuItem(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @Body() body: NewMenuItemDto,
  ): Promise<MenuItemDto> {
    return this.restaurants.addMenuItem(user, id, body);
  }
}
