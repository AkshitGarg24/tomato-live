import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../../src/common/auth/auth-user';

// The users of a request, as their token describes them.

export const customer = (id: string): AuthUser => ({ id, role: 'customer', restaurantId: null });
export const rider = (id: string): AuthUser => ({ id, role: 'rider', restaurantId: null });
export const staffOf = (restaurantId: string | null): AuthUser => ({
  id: randomUUID(),
  role: 'restaurant',
  restaurantId,
});
export const admin: AuthUser = { id: randomUUID(), role: 'admin', restaurantId: null };
