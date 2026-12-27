import type { QuestionType } from './prompt';
import type { SupportFacts } from './support-facts';

export const NO_ORDER_ANSWER = 'You have no order yet.';

/** The answer that our own code writes, from the same facts that the model gets (§16.5). */
export function templateAnswer(facts: SupportFacts, questionType: QuestionType): string {
  return [statusSentence(facts), delaySentence(facts, questionType), arrivalSentence(facts)]
    .filter(Boolean)
    .join(' ');
}

function statusSentence(facts: SupportFacts): string {
  const { role, status, minutesSince, rider, systemCancelReason } = facts;
  const order = role === 'customer' ? 'Your order' : 'The order';
  switch (status) {
    case 'PLACED':
      return `${order} is placed and waiting for the payment.`;
    case 'ACCEPTED':
      return `${order} is accepted and the restaurant is preparing it.`;
    case 'READY':
      return rider
        ? `${order} is ready and ${rider.name} will pick it up.`
        : `${order} is ready and we are looking for a rider.`;
    case 'PICKED_UP':
      return `${order} is on the way. ${rider!.name} picked it up ${ago(minutesSince.pickedUp)}.`;
    case 'DELIVERED':
      return `${order} was delivered ${ago(minutesSince.delivered)}.`;
    case 'CANCELLED':
      return `${order} was cancelled ${ago(minutesSince.cancelled)}${becauseOf(systemCancelReason)}.`;
  }
}

function delaySentence(facts: SupportFacts, questionType: QuestionType): string | undefined {
  const { status, isLate, minutesLate, reason } = facts;
  if (status === 'CANCELLED') return undefined;
  const verb = status === 'DELIVERED' ? 'was' : 'is';
  if (!isLate) return questionType === 'WHY_LATE' ? `It ${verb} on time.` : undefined;
  // A missing location is no cause of a delay.
  const link = reason === 'RIDER_OFFLINE' ? ', and' : ' because';
  return `It ${verb} about ${minutes(minutesLate)} late${link} ${delayExplanation(facts)}.`;
}

function arrivalSentence({ etaMinutes }: SupportFacts): string | undefined {
  return etaMinutes === null ? undefined : `It should arrive in about ${minutes(etaMinutes)}.`;
}

/** The reason of a late order in words. */
export function delayExplanation({ reason, status, minutesSince }: SupportFacts): string {
  switch (reason) {
    case 'PAYMENT_PENDING':
      return status === 'PLACED'
        ? 'the payment has not arrived yet'
        : 'the payment took longer than planned';
    case 'KITCHEN_DELAY':
      return `the restaurant ${status === 'ACCEPTED' ? 'needs' : 'needed'} longer than planned`;
    case 'OFFERS_NOT_ACCEPTED':
      return 'several riders could not take the order';
    case 'NO_RIDER_AVAILABLE':
      return `it ${minutesSince.assigned === null ? 'takes' : 'took'} longer than planned to find a rider`;
    case 'RIDER_OFFLINE':
      return 'we have no recent location from the rider';
    case 'RIDER_STATIONARY':
      return 'the rider has not moved for a few minutes';
    case 'RIDER_SLOW_TO_PICKUP':
      return `the pickup ${minutesSince.pickedUp === null ? 'takes' : 'took'} longer than planned`;
    case 'TRAFFIC_OR_DISTANCE':
      return `the ride ${status === 'DELIVERED' ? 'took' : 'takes'} longer than planned`;
    case 'ON_TIME':
    case null:
      throw new Error('Only a late order has a reason');
  }
}

function becauseOf(systemCancelReason: string | null): string {
  switch (systemCancelReason) {
    case 'PAYMENT_TIMEOUT':
      return ' because it was not paid in time';
    case 'NO_RIDER_AVAILABLE':
      return ' because no rider was found';
    default:
      return '';
  }
}

const minutes = (count: number) => `${count} ${count === 1 ? 'minute' : 'minutes'}`;

/** Also for an unknown time, which a finished step never has. */
const ago = (count: number | null) => (count ? `${minutes(count)} ago` : 'just now');
