import { Injectable } from '@nestjs/common';
import type { DatabaseOrTransaction } from '../../database/connect-database';
import { riders } from '../../database/schema/actors';

@Injectable()
export class RidersService {
  /** The id is the id of the user (D1). A new rider is offline until the first location ping (D19). */
  async create(database: DatabaseOrTransaction, id: string, capacity?: number): Promise<void> {
    await database.insert(riders).values({ id, capacity });
  }
}
