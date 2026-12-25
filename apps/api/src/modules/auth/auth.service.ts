import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { eq, SQL } from 'drizzle-orm';
import { AppException } from '../../common/errors/app.exception';
import {
  DATABASE,
  type Database,
  type DatabaseOrTransaction,
} from '../../database/connect-database';
import { restaurants, users } from '../../database/schema/actors';
import { LoginDto, LoginResponse, RegisterDto, RegisterResponse, UserDto } from './auth.dto';
import { PasswordService } from './password.service';
import { TokenService } from './token.service';

type User = typeof users.$inferSelect & { restaurantId: string | null };
type NewUser = Pick<typeof users.$inferInsert, 'email' | 'passwordHash' | 'name' | 'role'>;
type NewEvalUser = Pick<
  typeof users.$inferInsert,
  'name' | 'role' | 'defaultLat' | 'defaultLng'
> & {
  id: string;
};

@Injectable()
export class AuthService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
  ) {}

  async register({ email, password, name }: RegisterDto): Promise<RegisterResponse> {
    const passwordHash = await this.passwords.hash(password);
    const user = await this.createUser(this.database, {
      email,
      passwordHash,
      name,
      role: 'customer',
    });
    return { user: toUserDto(user), token: this.tokens.issue(user).token };
  }

  /** The caller creates the second row of a restaurant or rider, in the same transaction. */
  async createUser(database: DatabaseOrTransaction, values: NewUser): Promise<User> {
    // Not a search first: two requests at the same time would both find nothing.
    const [created] = await database
      .insert(users)
      .values(values)
      .onConflictDoNothing({ target: users.email })
      .returning();
    if (!created) throw new AppException('EMAIL_TAKEN', 'A user with this email already exists.');
    return { ...created, restaurantId: null };
  }

  /** Users for the judges' tests. They have no password, so only their token gives access. */
  async createEvalUsers(database: DatabaseOrTransaction, newUsers: NewEvalUser[]): Promise<void> {
    if (newUsers.length === 0) return;
    await database.insert(users).values(
      newUsers.map((user) => ({
        ...user,
        // The domain "invalid" can never exist, so no real person has this address.
        email: `eval-${randomUUID()}@eval.invalid`,
        isEval: true,
      })),
    );
  }

  async login({ email, password }: LoginDto): Promise<LoginResponse> {
    const user = await this.findUser(eq(users.email, email));
    const isCorrect = await this.passwords.verify(user?.passwordHash ?? null, password);
    if (!user || !isCorrect) {
      throw new AppException('UNAUTHENTICATED', 'Wrong email or password.');
    }

    const { token, expiresIn } = this.tokens.issue(user);
    return { user: toUserDto(user), token, expires_in: expiresIn };
  }

  async getUser(id: string): Promise<UserDto> {
    const user = await this.findUser(eq(users.id, id));
    // The token is valid, but for example the database was reset. Only a new login helps.
    if (!user) throw new AppException('UNAUTHENTICATED', 'The user of this token does not exist.');
    return toUserDto(user);
  }

  private async findUser(condition: SQL): Promise<User | undefined> {
    const [row] = await this.database
      .select({ user: users, restaurantId: restaurants.id })
      .from(users)
      .leftJoin(restaurants, eq(restaurants.ownerUserId, users.id))
      .where(condition);
    return row && { ...row.user, restaurantId: row.restaurantId };
  }
}

/** Names every field, so that the password hash can never be part of a response. */
export function toUserDto(user: User): UserDto {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    restaurant_id: user.restaurantId,
    created_at: user.createdAt.toISOString(),
  };
}
