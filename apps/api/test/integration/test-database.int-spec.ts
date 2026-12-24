import { createLogger } from '../../src/common/logger/logger';
import { connectDatabase, Database } from '../../src/database/connect-database';
import { users } from '../../src/database/schema/actors';
import { createTestDatabase } from './setup/test-database';

it('gives every caller its own tables', async () => {
  const logger = createLogger({ write: () => undefined });
  const urls = await Promise.all([createTestDatabase(), createTestDatabase()]);
  const [first, second] = (await Promise.all(urls.map((url) => connectDatabase(url, logger)))) as [
    Database,
    Database,
  ];

  await first.insert(users).values({ email: 'a@example.com', name: 'A', role: 'customer' });
  const rows = [await first.select().from(users), await second.select().from(users)];
  await Promise.all([first.$client.end(), second.$client.end()]);

  expect(rows.map(({ length }) => length)).toEqual([1, 0]);
});
