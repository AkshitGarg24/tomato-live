import { checkAnswer } from '../../src/modules/support/answer-check';
import { questionTypeOf } from '../../src/modules/support/prompt';
import { templateAnswer } from '../../src/modules/support/template-answer';
import {
  ago,
  deliveredLate,
  factsOf,
  lateSituations,
  SCENARIOS,
  type Situation,
  states,
} from '../support/support-scenarios';

const answerTo = (situation: Situation, question = 'Where is my order?') =>
  templateAnswer(factsOf(situation), questionTypeOf(question));

it.each<[string, Situation, string]>([
  ['placed', states.placed(), 'Your order is placed and waiting for the payment.'],
  ['accepted', states.accepted(), 'Your order is accepted and the restaurant is preparing it.'],
  ['searching', states.searching(), 'Your order is ready and we are looking for a rider.'],
  ['assigned', states.assigned(), 'Your order is ready and Asha Rao will pick it up.'],
  [
    'on the way',
    states.pickedUp(),
    'Your order is on the way. Asha Rao picked it up 6 minutes ago.',
  ],
])('says where an order is that is %s', (_name, situation, sentence) => {
  const { etaMinutes } = factsOf(situation);

  expect(answerTo(situation)).toBe(`${sentence} It should arrive in about ${etaMinutes} minutes.`);
});

it.each<[Situation, string]>([
  [states.delivered(), 'Your order was delivered 4 minutes ago.'],
  [states.delivered({ deliveredAt: ago(1) }), 'Your order was delivered 1 minute ago.'],
  [states.delivered({ deliveredAt: ago(0.2) }), 'Your order was delivered just now.'],
  [states.cancelled(), 'Your order was cancelled 4 minutes ago because it was not paid in time.'],
  [
    states.cancelled({ cancelReason: 'NO_RIDER_AVAILABLE' }),
    'Your order was cancelled 4 minutes ago because no rider was found.',
  ],
  [
    states.cancelled({ cancelledBy: 'customer', cancelReason: 'too slow' }),
    'Your order was cancelled 4 minutes ago.',
  ],
])('says how an order has ended (%#)', (situation, answer) => {
  expect(answerTo(situation)).toBe(answer);
});

describe('a late order', () => {
  it.each([
    ['PAYMENT_PENDING', ' because the payment has not arrived yet'],
    ['KITCHEN_DELAY', ' because the restaurant needs longer than planned'],
    ['OFFERS_NOT_ACCEPTED', ' because several riders could not take the order'],
    ['NO_RIDER_AVAILABLE', ' because it takes longer than planned to find a rider'],
    ['RIDER_OFFLINE', ', and we have no recent location from the rider'],
    ['RIDER_STATIONARY', ' because the rider has not moved for a few minutes'],
    ['RIDER_SLOW_TO_PICKUP', ' because the pickup takes longer than planned'],
    ['TRAFFIC_OR_DISTANCE', ' because the ride takes longer than planned'],
  ] as const)('has the reason %s', (code, text) => {
    const facts = factsOf(lateSituations[code]);

    expect(facts.reason).toBe(code);
    expect(answerTo(lateSituations[code])).toContain(
      `It is about ${facts.minutesLate} minute${facts.minutesLate === 1 ? '' : 's'} late${text}.`,
    );
  });

  it('that was delivered has its reason in the past', () => {
    expect(answerTo(deliveredLate)).toBe(
      'Your order was delivered 4 minutes ago. It was about 22 minutes late because the ' +
        'restaurant needed longer than planned.',
    );
  });

  it.each<[string, Situation, string]>([
    [
      'payment',
      states.accepted({ createdAt: ago(20), acceptedAt: ago(5) }),
      'the payment took longer',
    ],
    [
      'search',
      states.delivered({ createdAt: ago(60), acceptedAt: ago(60), readyAt: ago(45) }),
      'it took longer than planned to find a rider',
    ],
    [
      'pickup',
      states.pickedUp({
        createdAt: ago(45),
        acceptedAt: ago(45),
        readyAt: ago(30),
        assignedAt: ago(29),
      }),
      'the pickup took longer',
    ],
  ])('that has passed the slow stage (%s)', (_name, situation, text) => {
    expect(answerTo(situation)).toContain(text);
  });
});

it('says "on time" only when asked for a delay', () => {
  expect(answerTo(states.accepted(), 'Why is it late?')).toContain('It is on time.');
  expect(answerTo(states.delivered(), 'Why was it late?')).toContain('It was on time.');
  expect(answerTo(states.accepted())).not.toContain('on time');
  expect(answerTo(states.cancelled(), 'Why is it late?')).not.toContain('on time');
});

it.each(['restaurant', 'admin'] as const)(
  'does not call it "your order" for the role %s',
  (role) => {
    expect(answerTo({ ...states.pickedUp(), role })).toMatch(/^The order is on the way\./);
  },
);

describe.each(SCENARIOS)('$name', ({ facts, question, must, mustNot }) => {
  it.each(['customer', 'restaurant', 'admin'] as const)('has a valid answer for %s', (role) => {
    const answer = templateAnswer({ ...facts, role }, questionTypeOf(question));

    expect(checkAnswer(answer, { ...facts, role })).toBeUndefined();
    expect(answer).not.toMatch(/undefined|null|NaN|\b0 minutes ago|\b1 minutes/);
    if (role !== facts.role) return;
    for (const pattern of must) expect(answer).toMatch(pattern);
    for (const pattern of mustNot) expect(answer).not.toMatch(pattern);
  });
});
