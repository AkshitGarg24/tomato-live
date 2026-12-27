import { checkAnswer } from '../../src/modules/support/answer-check';
import { factsOf, lateSituations, type Situation, states } from '../support/support-scenarios';

const ALL = ['placed', 'accepted', 'searching', 'assigned', 'pickedUp', 'delivered', 'cancelled'];
type State = keyof typeof states;

/** The states in which this answer is accepted. */
const acceptedIn = (answer: string) =>
  ALL.filter((state) => checkAnswer(answer, factsOf(states[state as State]())) === undefined);
const check = (answer: string, situation: Situation) => checkAnswer(answer, factsOf(situation));

const AFTER_PAYMENT = ['accepted', 'searching', 'assigned', 'pickedUp', 'delivered'];
const AFTER_READY = ['searching', 'assigned', 'pickedUp', 'delivered'];
const AFTER_PICKUP = ['pickedUp', 'delivered'];

describe('a status in the present form', () => {
  it.each([
    ['Your order is placed', ['placed']],
    ['It is waiting for the payment', ['placed']],
    ['It is still unpaid', ['placed']],
    ['It is paid', AFTER_PAYMENT],
    ['Your order is accepted', ['accepted']],
    ['Your order is confirmed', ['accepted']],
    ['The restaurant is preparing it', ['accepted']],
    ['They are preparing it', ['accepted']],
    ['It is being prepared', ['accepted']],
    ['It is cooking', ['accepted']],
    ['It is being cooked', ['accepted']],
    ["It's in the kitchen", ['accepted']],
    ['It is ready', ['searching', 'assigned']],
    ['We are looking for a rider', ['searching']],
    ['We are searching for a rider', ['searching']],
    ['It is picked up', ['pickedUp']],
    ['It is collected', ['pickedUp']],
    ['It is now handed over to the rider', ['pickedUp']],
    ['It is on the way', ['pickedUp']],
    ["It's on its way", ['pickedUp']],
    ['It is out for delivery', ['pickedUp']],
    ['It is in transit', ['pickedUp']],
    ['Your rider is heading to you', ['pickedUp']],
    ['It is dispatched', ['pickedUp']],
    ['It is delivered', ['delivered']],
    ['It is completed', ['delivered']],
    ['It is at your door', ['delivered']],
    ['It is cancelled', ['cancelled']],
  ])('"%s"', (answer, states) => {
    expect(acceptedIn(answer)).toEqual(states);
  });
});

describe('a status in the past form', () => {
  it.each([
    ['Your order was placed', ALL],
    ['We received your order', ALL],
    ['The restaurant has received your order', ALL],
    ['It was unpaid', ['placed']],
    ['Your payment was received', AFTER_PAYMENT],
    ['The payment has been confirmed', AFTER_PAYMENT],
    ['Payment succeeded', AFTER_PAYMENT],
    ['It was accepted', AFTER_PAYMENT],
    ['The restaurant was preparing it', AFTER_PAYMENT],
    ['It was being cooked', AFTER_PAYMENT],
    ['It was ready', AFTER_READY],
    ['We were looking for a rider', AFTER_READY],
    ['It was picked up', AFTER_PICKUP],
    ['Your rider picked it up', AFTER_PICKUP],
    ['It left the restaurant', AFTER_PICKUP],
    ['It was on the way', AFTER_PICKUP],
    ['It has been dispatched', AFTER_PICKUP],
    ['It has been delivered', ['delivered']],
    ['It has arrived', ['delivered']],
    ['It was dropped off', ['delivered']],
    ['It was handed over to you', ['delivered']],
    ['You have received your order', ['delivered']],
    ['It was cancelled', ['cancelled']],
    ['It was canceled', ['cancelled']],
    ['It was refunded', []],
  ])('"%s"', (answer, states) => {
    expect(acceptedIn(answer)).toEqual(states);
  });

  it('"refunded" needs a refund', () => {
    const facts = (paymentStatus: 'REFUND_PENDING' | 'REFUNDED') =>
      factsOf(states.cancelled({ paymentStatus }));

    expect(checkAnswer('It was refunded.', facts('REFUNDED'))).toBeUndefined();
    expect(checkAnswer('It was refunded.', facts('REFUND_PENDING'))).toBe('refunded');
  });
});

describe('a status that has not happened', () => {
  it.each([
    'It has not been delivered yet.',
    "It hasn't been picked up yet.",
    'It will be delivered soon.',
    "It'll be delivered soon.",
    'You can track it until it is delivered.',
    'Once it is picked up you can follow the rider.',
    'The rider is on the way to the restaurant.',
    'The rider is on the way to pick up your order.',
    'The rider has arrived at the restaurant.',
    'Your rider is on the way to Dosa House.',
  ])('does not count: "%s"', (answer) => {
    expect(check(answer, states.assigned())).toBeUndefined();
  });

  it.each([
    'It is not ready, but it was delivered.',
    'When I checked, it was delivered.',
    'When I looked it was delivered.',
    'After a short delay your order was delivered.',
    'I can confirm it was delivered.',
    'I can confirm that it is delivered.',
    'Happy to say it is delivered.',
    'There is no doubt it was delivered.',
    'YOUR ORDER IS DELIVERED!',
    'It’s delivered.',
    'Your order is on the way.',
  ])('counts: "%s"', (answer) => {
    expect(check(answer, states.accepted())).toBeDefined();
  });

  it('counts for the present state too', () => {
    expect(check('Your order is ready and waiting at the restaurant.', states.pickedUp())).toBe(
      'ready',
    );
    expect(
      check('Your order is placed and waiting for the payment.', states.accepted()),
    ).toBeDefined();
  });
});

describe('names', () => {
  const named = (restaurantName: string, item: string, riderName = 'Asha'): Situation => ({
    ...states.assigned(),
    rows: {
      restaurantName,
      riderName,
      items: [{ menuItemId: null, name: item, quantity: 1, unitPricePaise: 100 }],
    },
  });

  it('do not count as a status', () => {
    const situation = named('On The Way Diner', 'Delivered Fresh Salad (hot)', 'Ready Singh');

    for (const answer of [
      'Your Delivered Fresh Salad (hot) from On The Way Diner is ready.',
      'Ready Singh will bring the delivered fresh salad (hot).',
    ]) {
      expect(check(answer, situation)).toBeUndefined();
    }
  });

  it.each(['delivered', 'your order was delivered', 'Delivered 5 minutes ago', 'on time'])(
    'cannot switch off the check: %s',
    (name) => {
      const answer = 'Your order was delivered 5 minutes ago. It is delivered on time.';
      expect(check(answer, named(name, name))).toBe('delivered');
    },
  );

  it('may have letters of any script, the rest of the answer not', () => {
    const situation = named('डोसा हाउस', 'Crème brûlée');

    expect(check('Your crème brûlée from डोसा हाउस is ready.', situation)).toBeUndefined();
    expect(check('आपका ऑर्डर तैयार है', situation)).toBeDefined();
  });
});

describe('minutes', () => {
  // Placed 26, paid 25, ready 11, assigned 10, picked up 6 minutes ago, promised in 8.
  it.each([
    'It was picked up 6 minutes ago.',
    'It was picked up six minutes ago.',
    'It was placed twenty-six minutes ago.',
    'It was picked up 6 min ago.',
    'It was ready 10 to 11 minutes ago.',
    'The rider has moved for a few minutes.',
    'It has 2 items.',
  ])('of the facts: "%s"', (answer) => {
    expect(check(answer, states.pickedUp())).toBeUndefined();
  });

  it.each([
    'It will arrive in 77 minutes.',
    'It will arrive in seventy-seven minutes.',
    'It will arrive in 6.5 minutes.',
    'It will arrive in 2 to 6 minutes.',
    'It will arrive in 6-77 mins.',
    'It will arrive in a minute.',
    'It will arrive in 2 hours.',
    'It will arrive in half an hour.',
  ])('that nobody knows: "%s"', (answer) => {
    expect(check(answer, states.pickedUp())).toBeDefined();
  });
});

describe('lateness', () => {
  const [late, onTime] = [lateSituations.KITCHEN_DELAY, states.accepted()];

  it.each([
    'It is late.',
    'It is delayed.',
    'It will be late.',
    'Sorry for the delay.',
    'It is not on time.',
    "It won't arrive on time.",
  ])('"%s" is only right for a late order', (answer) => {
    expect(check(answer, late)).toBeUndefined();
    expect(check(answer, onTime)).toBeDefined();
    expect(check(answer, states.cancelled())).toBeDefined();
  });

  it.each([
    'It is on time.',
    'It should arrive on time.',
    'It will be on time.',
    'It is not late.',
    "It isn't delayed.",
    'There is no delay.',
  ])('"%s" is only right for an order on time', (answer) => {
    expect(check(answer, onTime)).toBeUndefined();
    expect(check(answer, late)).toBeDefined();
    expect(check(answer, states.cancelled())).toBeDefined();
  });

  it('"later" says nothing about it', () => {
    expect(check('Please ask again later.', onTime)).toBeUndefined();
  });
});
