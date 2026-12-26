// The pub/sub channels of master plan §8.3.

/** Events for the ops dashboard. */
export const OPS_CHANNEL = 'chan:ops';

/** Tracking events of one order. */
export const orderChannel = (orderId: string) => `chan:order:${orderId}`;
