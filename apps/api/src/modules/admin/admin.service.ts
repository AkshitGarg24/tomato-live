import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Database } from '../../database/connect-database';
import { inTransaction } from '../../database/transaction';
import { UserDto } from '../auth/auth.dto';
import { AuthService, toUserDto } from '../auth/auth.service';
import { PasswordService } from '../auth/password.service';
import { RestaurantsService } from '../restaurants/restaurants.service';
import { RidersService } from '../riders/riders.service';
import { NewUserDto } from './admin.dto';

@Injectable()
export class AdminService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly auth: AuthService,
    private readonly passwords: PasswordService,
    private readonly restaurants: RestaurantsService,
    private readonly riders: RidersService,
  ) {}

  /** Creates the user and the second row of its role together, or nothing. */
  async createUser(body: NewUserDto): Promise<UserDto> {
    const { email, name, role } = body;
    // Before the transaction: hashing is slow, and would keep a database connection busy.
    const passwordHash = await this.passwords.hash(body.password);

    return inTransaction(this.database, async (tx) => {
      const user = await this.auth.createUser(tx, { email, passwordHash, name, role });
      if (role === 'restaurant') {
        // Validation has checked that the restaurant is there.
        const restaurant = await this.restaurants.create(tx, user.id, body.restaurant!);
        user.restaurantId = restaurant.id;
      }
      if (role === 'rider') await this.riders.create(tx, user.id, body.rider?.capacity);
      return toUserDto(user);
    });
  }
}
