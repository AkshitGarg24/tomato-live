import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Role } from '../../common/auth/auth-user';
import { Position } from '../../common/earth';
import { DATABASE, type Database } from '../../database/connect-database';
import { inTransaction } from '../../database/transaction';
import { AuthService } from '../auth/auth.service';
import { TokenService } from '../auth/token.service';
import { LocationService } from '../location/location.service';
import { RestaurantsService } from '../restaurants/restaurants.service';
import { RidersService } from '../riders/riders.service';
import { ActorsResponse, NewActorsDto } from './eval.dto';
import { randomPointWithin } from './random-point';

const WORK_RADIUS_KM = 2;
const HOME_RADIUS_KM = 3;

const MENU = [
  { name: 'Masala Dosa', price: 99 },
  { name: 'Veg Biryani', price: 179 },
  { name: 'Paneer Tikka', price: 229 },
  { name: 'Butter Chicken', price: 299 },
  { name: 'Chicken Biryani', price: 349 },
];

@Injectable()
export class EvalService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly restaurants: RestaurantsService,
    private readonly riders: RidersService,
    private readonly location: LocationService,
  ) {}

  /**
   * Creates all actors or none. Only a Redis failure leaves users behind. Nobody has their tokens,
   * but some riders can look online: until they have been silent for 60 seconds once the offline
   * sweeper exists (Section 6), and forever before that.
   */
  async createActors(body: NewActorsDto): Promise<ActorsResponse> {
    const { near, rider_capacity: capacity } = body;
    // The ids are created here, not by Postgres, so that each owner is linked to a restaurant
    // without relying on the order of the returned rows.
    const riders = newActors(body.riders, 'rider', 'Eval Rider', near, WORK_RADIUS_KM);
    const customers = newActors(body.customers, 'customer', 'Eval Customer', near, HOME_RADIUS_KM);
    const restaurants = newActors(
      body.restaurants,
      'restaurant',
      'Eval Restaurant',
      near,
      WORK_RADIUS_KM,
    ).map((owner) => ({ ...owner, id: randomUUID(), ownerUserId: owner.id }));

    await inTransaction(this.database, async (tx) => {
      await this.auth.createEvalUsers(tx, [
        ...riders.map(({ id, name, role }) => ({ id, name, role })),
        ...restaurants.map(({ ownerUserId, name, role }) => ({ id: ownerUserId, name, role })),
        ...customers.map(({ id, name, role, lat, lng }) => ({
          id,
          name,
          role,
          defaultLat: lat,
          defaultLng: lng,
        })),
      ]);
      await this.riders.createMany(
        tx,
        riders.map(({ id }) => id),
        capacity,
      );
      await this.restaurants.createWithMenu(tx, restaurants, MENU);
    });
    // After the commit: otherwise Redis could hold riders that do not exist.
    await this.location.putOnline(riders);

    return {
      riders: riders.map(({ id, role }) => ({ id, token: this.tokenOf(id, role), capacity })),
      restaurants: restaurants.map(({ id, ownerUserId, role }) => ({
        id,
        token: this.tokenOf(ownerUserId, role, id),
      })),
      customers: customers.map(({ id, role }) => ({ id, token: this.tokenOf(id, role) })),
    };
  }

  private tokenOf(id: string, role: Role, restaurantId: string | null = null): string {
    return this.tokens.issue({ id, role, restaurantId }).token;
  }
}

interface Actor extends Position {
  id: string;
  name: string;
  role: Role;
}

function newActors(
  count: number,
  role: Role,
  label: string,
  near: Position,
  radiusKm: number,
): Actor[] {
  return Array.from({ length: count }, (_, index) => ({
    id: randomUUID(),
    name: `${label} ${index + 1}`,
    role,
    ...randomPointWithin(near, radiusKm),
  }));
}
