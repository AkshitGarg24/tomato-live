import { Module } from '@nestjs/common';
import { JobsModule } from '../../queue/jobs.module';
import { OffersModule } from '../dispatch/offers.module';
import { LocationModule } from '../location/location.module';
import { RestaurantsModule } from '../restaurants/restaurants.module';
import { RidersModule } from '../riders/riders.module';
import { AfterStatusChange } from './after-status-change';
import { CreateOrderService } from './create-order.service';
import { OrderDelayService } from './order-delay.service';
import { OrderDispatchService } from './order-dispatch.service';
import { OrderStatusService } from './order-status.service';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { RestaurantOrdersController } from './restaurant-orders.controller';
import { StatusMessages } from './status-messages';

@Module({
  imports: [JobsModule, LocationModule, OffersModule, RestaurantsModule, RidersModule],
  controllers: [OrdersController, RestaurantOrdersController],
  providers: [
    AfterStatusChange,
    CreateOrderService,
    OrderDelayService,
    OrderDispatchService,
    OrdersService,
    OrderStatusService,
    StatusMessages,
  ],
  exports: [
    AfterStatusChange,
    CreateOrderService,
    OrderDelayService,
    OrderDispatchService,
    OrdersService,
    OrderStatusService,
  ],
})
export class OrdersModule {}
