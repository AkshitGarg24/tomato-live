import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LocationModule } from '../location/location.module';
import { RestaurantsModule } from '../restaurants/restaurants.module';
import { RidersModule } from '../riders/riders.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AuditService } from './audit.service';
import { DelaysService } from './delays.service';
import { OpsService } from './ops.service';

@Module({
  imports: [AuthModule, LocationModule, RestaurantsModule, RidersModule],
  controllers: [AdminController],
  providers: [AdminService, AuditService, DelaysService, OpsService],
})
export class AdminModule {}
