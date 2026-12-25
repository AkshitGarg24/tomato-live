import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, lte, SQL, sql } from 'drizzle-orm';
import type { AuthUser } from '../../common/auth/auth-user';
import { AppException } from '../../common/errors/app.exception';
import { toPaise, toRupees } from '../../common/money';
import { toPage } from '../../common/pagination/page';
import {
  DATABASE,
  type Database,
  type DatabaseOrTransaction,
} from '../../database/connect-database';
import { menuItems, restaurants } from '../../database/schema/actors';
import {
  MenuItemDto,
  MenuResponse,
  NewMenuItemDto,
  NewRestaurantDto,
  Point,
  RestaurantsQuery,
  RestaurantsResponse,
} from './restaurants.dto';

type Restaurant = typeof restaurants.$inferSelect;

// The same value as in Redis, which finds the riders near a restaurant.
const EARTH_RADIUS_KM = 6372.797560856;

@Injectable()
export class RestaurantsService {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  /** Nearest first. Without "near", every distance is 0, so the order is by id. */
  async list({ near, radius_km, limit, cursor }: RestaurantsQuery): Promise<RestaurantsResponse> {
    const ranked = this.database.$with('ranked').as(
      this.database
        .select({
          id: restaurants.id,
          name: restaurants.name,
          lat: restaurants.lat,
          lng: restaurants.lng,
          is_open: restaurants.isOpen,
          avg_prep_minutes: restaurants.avgPrepMinutes,
          distance_km: (near ? distanceKm(near) : sql<number>`0::float8`).as('distance_km'),
        })
        .from(restaurants),
    );
    const position = { distance: ranked.distance_km, id: ranked.id };
    // Several restaurants can have the same distance, so the id is part of the position.
    const afterCursor =
      cursor &&
      sql`(${ranked.distance_km}, ${ranked.id}) > ${this.database
        .select(position)
        .from(ranked)
        .where(eq(ranked.id, cursor))}`;

    const rows = await this.database
      .with(ranked)
      .select()
      .from(ranked)
      .where(and(near && lte(ranked.distance_km, radius_km), afterCursor || undefined))
      .orderBy(asc(ranked.distance_km), asc(ranked.id))
      .limit(limit + 1);

    return toPage(
      rows.map((row) => ({
        ...row,
        distance_km: near ? Math.round(row.distance_km * 100) / 100 : null,
      })),
      limit,
    );
  }

  async getMenu(id: string): Promise<MenuResponse> {
    await this.find(id);
    const items = await this.database
      .select()
      .from(menuItems)
      .where(eq(menuItems.restaurantId, id))
      .orderBy(asc(menuItems.name), asc(menuItems.id));
    return { restaurant_id: id, items: items.map(toMenuItemDto) };
  }

  /** For the owner of the restaurant and for admins. */
  async addMenuItem(user: AuthUser, id: string, item: NewMenuItemDto): Promise<MenuItemDto> {
    if (user.role !== 'admin' && user.restaurantId !== id) throw notFound();
    await this.find(id);

    const [created] = await this.database
      .insert(menuItems)
      .values({
        restaurantId: id,
        name: item.name,
        pricePaise: toPaise(item.price),
        isAvailable: item.is_available,
      })
      .returning();
    return toMenuItemDto(created!);
  }

  /** An open restaurant without a menu. */
  async create(
    database: DatabaseOrTransaction,
    ownerUserId: string,
    { name, lat, lng }: NewRestaurantDto,
  ): Promise<Restaurant> {
    const [created] = await database
      .insert(restaurants)
      .values({ ownerUserId, name, lat, lng, isOpen: true })
      .returning();
    return created!;
  }

  private async find(id: string): Promise<Restaurant> {
    const [restaurant] = await this.database
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, id));
    if (!restaurant) throw notFound();
    return restaurant;
  }
}

/** The same answer for a missing restaurant and for the restaurant of another owner (D2). */
function notFound(): AppException {
  return new AppException('NOT_FOUND', 'Restaurant not found.');
}

/** The haversine formula: the straight-line distance on the surface of the Earth. */
function distanceKm({ lat, lng }: Point): SQL<number> {
  return sql<number>`2 * ${EARTH_RADIUS_KM}::float8 * asin(sqrt(least(1,
    sin(radians(${restaurants.lat} - ${lat}::float8) / 2) ^ 2
    + cos(radians(${lat}::float8)) * cos(radians(${restaurants.lat}))
    * sin(radians(${restaurants.lng} - ${lng}::float8) / 2) ^ 2
  )))`;
}

function toMenuItemDto(item: typeof menuItems.$inferSelect): MenuItemDto {
  return {
    id: item.id,
    name: item.name,
    price: toRupees(item.pricePaise),
    is_available: item.isAvailable,
  };
}
