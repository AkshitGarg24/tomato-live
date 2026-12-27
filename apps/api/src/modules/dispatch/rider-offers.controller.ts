import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { ApiNeedsToken } from '../../common/auth/api-needs-token.decorator';
import type { AuthUser } from '../../common/auth/auth-user';
import {
  ApiErrorResponse,
  ApiInvalidInput,
} from '../../common/errors/api-error-response.decorator';
import { AppException } from '../../common/errors/app.exception';
import { IdParam } from '../../common/pipes/id-param.decorator';
import { HighRateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';
import { RidersService } from '../riders/riders.service';
import { DispatchMetrics } from './dispatch-metrics';
import { OfferResponseService } from './offer-response.service';
import { OffersService } from './offers.service';
import { AcceptedOfferResponse, DeclinedOfferResponse, OffersResponse } from './rider-offers.dto';

@ApiTags('Riders')
@ApiNeedsToken()
@HighRateLimit()
@Controller('api/riders')
export class RiderOffersController {
  constructor(
    private readonly offers: OffersService,
    private readonly offerResponse: OfferResponseService,
    private readonly riders: RidersService,
    private readonly metrics: DispatchMetrics,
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

  @Post(':id/offers/:offerId/accept')
  @HttpCode(200)
  @Roles('rider')
  @ApiOperation({
    summary: 'Accept an offer (rider)',
    description:
      'The order is then yours. You have 30 seconds, also while you are offline. Accepting the same ' +
      'offer again changes nothing and returns the order as it is now. A body is ignored.',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'Your own id.' })
  @ApiParam({ name: 'offerId', format: 'uuid' })
  @ApiOkResponse({ type: AcceptedOfferResponse })
  @ApiInvalidInput('offerId', 'must be a UUID')
  @ApiErrorResponse('NOT_FOUND', 'This is not your own id, or you have no such offer.', {
    message: 'Offer not found.',
  })
  // The first of these four is the example in the documentation.
  @ApiErrorResponse('OFFER_EXPIRED', 'The 30 seconds are over.', {
    message: 'The time to answer this offer is over.',
  })
  @ApiErrorResponse('OFFER_NOT_PENDING', 'The offer was declined or cancelled.', {
    message: 'This offer was declined or cancelled.',
  })
  @ApiErrorResponse('ORDER_ALREADY_ASSIGNED', 'The order already has a rider.', {
    message: 'This order already has a rider.',
  })
  @ApiErrorResponse(
    'RIDER_AT_CAPACITY',
    'You are full. The offer stays open until its time ends.',
    {
      message: 'You already carry as many orders as you can.',
    },
  )
  @ApiErrorResponse('SERVICE_UNAVAILABLE', 'The database is busy. Nothing was saved.', {
    message: 'The database is busy or not reachable. Nothing was saved, so you can try again.',
  })
  async accept(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @IdParam('offerId') offerId: string,
  ): Promise<AcceptedOfferResponse> {
    if (id !== user.id) throw new AppException('NOT_FOUND', 'Rider not found.');
    const { response, secondsToAssign } = await this.offerResponse.accept(id, offerId);
    if (typeof secondsToAssign === 'number') this.metrics.countAssignment(secondsToAssign);
    return response;
  }

  @Post(':id/offers/:offerId/decline')
  @HttpCode(200)
  @Roles('rider')
  @ApiOperation({
    summary: 'Decline an offer (rider)',
    description:
      'The order goes to the next rider at once. Declining the same offer again changes nothing. A ' +
      'body is ignored.',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'Your own id.' })
  @ApiParam({ name: 'offerId', format: 'uuid' })
  @ApiOkResponse({ type: DeclinedOfferResponse })
  @ApiInvalidInput('offerId', 'must be a UUID')
  @ApiErrorResponse('NOT_FOUND', 'This is not your own id, or you have no such offer.', {
    message: 'Offer not found.',
  })
  // The first of these two is the example in the documentation.
  @ApiErrorResponse('OFFER_EXPIRED', 'The 30 seconds are over.', {
    message: 'The time to answer this offer is over.',
  })
  @ApiErrorResponse('OFFER_NOT_PENDING', 'You have accepted the offer, or it was cancelled.', {
    message: 'You have already accepted this offer.',
  })
  @ApiErrorResponse('SERVICE_UNAVAILABLE', 'The database is busy. Nothing was saved.', {
    message: 'The database is busy or not reachable. Nothing was saved, so you can try again.',
  })
  decline(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @IdParam('offerId') offerId: string,
  ): Promise<DeclinedOfferResponse> {
    if (id !== user.id) throw new AppException('NOT_FOUND', 'Rider not found.');
    return this.offerResponse.decline(id, offerId);
  }
}
