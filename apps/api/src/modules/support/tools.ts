import type { Interactions } from '@google/genai';
import type { SupportFacts } from './support-facts';
import { delayExplanation } from './template-answer';

export type ToolName = 'get_order' | 'get_rider_location';

// Without parameters: a tool knows only the order of the question, so the model cannot ask for another.
export const TOOLS: Interactions.Tool[] = [
  {
    type: 'function',
    name: 'get_order',
    description:
      'The order: its status, items, times and delay. All times are minutes. minutes_since is null ' +
      'for a step that has not happened. promised_in_minutes is negative after the promised time.',
  },
  {
    type: 'function',
    name: 'get_rider_location',
    description: 'How far the rider is from the restaurant and the customer, if known.',
  },
];

export const isToolName = (name: string): name is ToolName =>
  TOOLS.some((tool) => 'name' in tool && tool.name === name);

/** What the model gets. Never the name of the rider (master plan §16.3). */
export function resultOf(tool: ToolName, facts: SupportFacts): object {
  return tool === 'get_order' ? orderResult(facts) : riderResult(facts);
}

function orderResult(facts: SupportFacts) {
  const { minutesSince } = facts;
  return {
    status: facts.status,
    status_explanation: statusExplanation(facts),
    payment_status: facts.paymentStatus,
    restaurant: facts.restaurant,
    items: facts.items,
    minutes_since: {
      placed: minutesSince.placed,
      paid: minutesSince.paid,
      ready: minutesSince.ready,
      rider_assigned: minutesSince.assigned,
      picked_up: minutesSince.pickedUp,
      delivered: minutesSince.delivered,
      cancelled: minutesSince.cancelled,
    },
    eta_minutes: facts.etaMinutes,
    // Otherwise, the model says that a delivered order will arrive.
    promised_in_minutes: facts.etaMinutes === null ? null : facts.promisedInMinutes,
    is_late: facts.isLate,
    minutes_late: facts.minutesLate,
    delay_reason: facts.isLate
      ? { code: facts.reason, explanation: delayExplanation(facts) }
      : null,
    cancelled_by: facts.cancelledBy,
    cancel_reason: facts.systemCancelReason,
    timeline: facts.timeline.map(({ type, status, minutesAgo }) => ({
      type,
      status,
      minutes_ago: minutesAgo,
    })),
  };
}

function riderResult({ status, rider }: SupportFacts) {
  if (status === 'DELIVERED' || status === 'CANCELLED') return { note: 'The order has ended.' };
  if (!rider) return { note: 'No rider is assigned yet.' };
  const { place } = rider;
  if (!place || place === 'UNKNOWN') return { note: 'The location of the rider is not known.' };
  return {
    distance_to_restaurant_m: place.distanceToRestaurantM,
    distance_to_customer_m: place.distanceToCustomerM,
    seconds_since_last_ping: place.secondsSinceLastPing,
    online: place.isOnline,
  };
}

function statusExplanation({ role, status, rider }: SupportFacts): string {
  const customer = role === 'customer' ? 'you' : 'the customer';
  switch (status) {
    case 'PLACED':
      return 'placed, waiting for the payment';
    case 'ACCEPTED':
      return 'paid, the restaurant is preparing it';
    case 'READY':
      return rider
        ? 'ready at the restaurant, a rider will pick it up'
        : 'ready at the restaurant, we are looking for a rider';
    case 'PICKED_UP':
      return `picked up, the rider is on the way to ${customer}`;
    case 'DELIVERED':
      return `delivered to ${customer}`;
    case 'CANCELLED':
      return 'cancelled';
  }
}
