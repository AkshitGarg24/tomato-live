import { questionTypeOf } from '../../src/modules/support/prompt';

describe('questionTypeOf', () => {
  it.each([
    ['Why is it late?', 'WHY_LATE'],
    ['WHERE IS IT? WHY SO SLOW?', 'WHY_LATE'],
    ['How long will it take?', 'WHY_LATE'],
    ['Where is my order?', 'WHERE_IS_MY_ORDER'],
    ['Where is my chocolate cake?', 'WHERE_IS_MY_ORDER'],
    ['When does it arrive?', 'WHERE_IS_MY_ORDER'],
    ['Tell me the details', 'OTHER'],
    ['??', 'OTHER'],
  ])('of "%s" is %s', (question, type) => {
    expect(questionTypeOf(question)).toBe(type);
  });
});
