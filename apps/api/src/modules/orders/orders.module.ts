import { Module } from '@nestjs/common';
import { OffersModule } from '../dispatch/offers.module';
import { RestaurantsModule } from '../restaurants/restaurants.module';
import { CreateOrderService } from './create-order.service';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { RestaurantOrdersController } from './restaurant-orders.controller';

@Module({
  imports: [OffersModule, RestaurantsModule],
  controllers: [OrdersController, RestaurantOrdersController],
  providers: [CreateOrderService, OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
