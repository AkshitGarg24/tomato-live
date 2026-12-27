import type { OrderStatus } from './api';

export const STATUS_COLORS: Record<OrderStatus, string> = {
  PLACED: '#78716c',
  ACCEPTED: '#7c3aed',
  READY: '#d97706',
  PICKED_UP: '#2563eb',
  DELIVERED: '#16a34a',
  CANCELLED: '#57534e',
};
