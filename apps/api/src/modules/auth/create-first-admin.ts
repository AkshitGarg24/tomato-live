import { eq } from 'drizzle-orm';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { Logger } from 'pino';
import { describeError, StartupError } from '../../common/errors/startup-error';
import { connectDatabase, Database } from '../../database/connect-database';
import { users } from '../../database/schema/actors';
import { PasswordService } from './password.service';

export interface Credentials {
  email: string;
  password: string;
}

/**
 * Creates the first admin (D37), or throws a StartupError. An existing admin stays unchanged, also
 * if the password differs. Several processes can call this at once: Postgres accepts the email once.
 */
export async function createFirstAdmin(
  url: string,
  credentials: Credentials,
  logger: Logger,
): Promise<void> {
  const database = await connectDatabase(url, logger);
  try {
    await createIfMissing(database, credentials, logger);
  } catch (error) {
    if (error instanceof StartupError) throw error;
    // Drizzle's own message contains the email and the password hash.
    const reason = error instanceof DrizzleQueryError ? error.cause : error;
    throw new StartupError(`Creating the first admin failed: ${describeError(reason)}`);
  } finally {
    await database.$client.end();
  }
}

async function createIfMissing(
  database: Database,
  { email, password }: Credentials,
  logger: Logger,
): Promise<void> {
  const passwordHash = await new PasswordService().hash(password);
  const [created] = await database
    .insert(users)
    .values({ email, passwordHash, name: 'Admin', role: 'admin' })
    .onConflictDoNothing({ target: users.email })
    .returning({ id: users.id });
  if (created) {
    logger.info({ user_id: created.id }, 'First admin created');
    return;
  }

  const [existing] = await database
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(eq(users.email, email));
  if (existing?.role !== 'admin') {
    throw new StartupError(
      'ADMIN_EMAIL belongs to a user who is not an admin. Use another email: an existing account is never promoted.',
    );
  }
  logger.info({ user_id: existing.id }, 'The admin already exists');
}
