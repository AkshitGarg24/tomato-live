import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import {
  DATABASE,
  type Database,
  type DatabaseOrTransaction,
} from '../../database/connect-database';
import { riders } from '../../database/schema/actors';

@Injectable()
export class RidersService {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  async exists(id: string): Promise<boolean> {
    return (await this.database.$count(riders, eq(riders.id, id))) > 0;
  }

  /**
   * The id is the id of the user (D1). A new rider is offline until the first location ping (D19);
   * only the eval hook puts its riders online itself (D20).
   */
  async create(database: DatabaseOrTransaction, id: string, capacity?: number): Promise<void> {
    await database.insert(riders).values({ id, capacity });
  }

  async createMany(
    database: DatabaseOrTransaction,
    ids: string[],
    capacity: number,
  ): Promise<void> {
    if (ids.length === 0) return;
    await database.insert(riders).values(ids.map((id) => ({ id, capacity })));
  }

  /**
   * The rider carries one order less. Postgres refuses a load below 0, which can only come from a bug,
   * and the whole change is then undone.
   */
  async release(tx: DatabaseOrTransaction, id: string): Promise<void> {
    await tx
      .update(riders)
      .set({ activeOrders: sql`${riders.activeOrders} - 1` })
      .where(eq(riders.id, id));
  }
}
