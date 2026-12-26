import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { ApiNeedsToken } from '../../common/auth/api-needs-token.decorator';
import type { AuthUser } from '../../common/auth/auth-user';
import {
  ApiErrorResponse,
  ApiInvalidInput,
} from '../../common/errors/api-error-response.decorator';
import { AppException } from '../../common/errors/app.exception';
import { IdParam } from '../../common/pipes/id-param.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { RidersService } from '../riders/riders.service';
import { OffersService } from './offers.service';
import { OffersResponse } from './rider-offers.dto';

@ApiTags('Riders')
@ApiNeedsToken()
@Controller('api/riders')
export class RiderOffersController {
  constructor(
    private readonly offers: OffersService,
    private readonly riders: RidersService,
  ) {}

  @Get(':id/offers')
  @Roles('rider', 'admin')
  @ApiOperation({
    summary: 'The open offers of a rider (the rider, or admin)',
    description: 'Only offers that the rider can still accept. The list is empty if there is none.',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'Your own id. For an admin, any rider.' })
  @ApiOkResponse({ type: OffersResponse })
  @ApiInvalidInput('id', 'must be a UUID')
  @ApiErrorResponse('NOT_FOUND', 'The rider does not exist, or this is not your own id.', {
    message: 'Rider not found.',
  })
  async list(@CurrentUser() user: AuthUser, @IdParam() id: string): Promise<OffersResponse> {
    const isVisible = user.role === 'admin' ? await this.riders.exists(id) : id === user.id;
    if (!isVisible) throw new AppException('NOT_FOUND', 'Rider not found.');
    return { offers: await this.offers.listOpen(id) };
  }
}
