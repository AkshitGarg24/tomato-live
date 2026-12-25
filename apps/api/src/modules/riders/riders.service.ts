import { Injectable } from '@nestjs/common';
import type { DatabaseOrTransaction } from '../../database/connect-database';
import { riders } from '../../database/schema/actors';

@Injectable()
export class RidersService {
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
}
