import { Module } from '@nestjs/common';
import { OffersModule } from '../dispatch/offers.module';
import { RestaurantsModule } from '../restaurants/restaurants.module';
import { RidersModule } from '../riders/riders.module';
import { CreateOrderService } from './create-order.service';
import { OrderStatusService } from './order-status.service';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { RestaurantOrdersController } from './restaurant-orders.controller';

@Module({
  imports: [OffersModule, RestaurantsModule, RidersModule],
  controllers: [OrdersController, RestaurantOrdersController],
  providers: [CreateOrderService, OrdersService, OrderStatusService],
  exports: [OrdersService, OrderStatusService],
})
export class OrdersModule {}
