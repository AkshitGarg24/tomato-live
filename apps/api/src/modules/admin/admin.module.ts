import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RestaurantsModule } from '../restaurants/restaurants.module';
import { RidersModule } from '../riders/riders.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AuditService } from './audit.service';
import { DelaysService } from './delays.service';

@Module({
  imports: [AuthModule, RestaurantsModule, RidersModule],
  controllers: [AdminController],
  providers: [AdminService, AuditService, DelaysService],
})
export class AdminModule {}
