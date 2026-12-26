import { byScore } from '../../src/modules/dispatch/score';

const idle = (distanceM: number) => ({ distanceM, isBusy: false });
const busy = (distanceM: number) => ({ distanceM, isBusy: true });

describe('byScore', () => {
  it.each([
    ['the nearer rider', [idle(900), idle(300), idle(600)], [idle(300), idle(600), idle(900)]],
    ['the nearer one of two busy riders', [busy(900), busy(300)], [busy(300), busy(900)]],
    ['an idle rider who is 1,400 m further away', [busy(0), idle(1_400)], [idle(1_400), busy(0)]],
    ['a busy rider who is 1,600 m nearer', [idle(1_600), busy(0)], [busy(0), idle(1_600)]],
    ['the nearer rider if the scores are equal', [idle(1_500), busy(0)], [busy(0), idle(1_500)]],
    ['nobody in an empty list', [], []],
  ])('puts first: %s', (_name, riders, expected) => {
    expect(byScore(riders)).toEqual(expected);
  });

  it('does not change its input', () => {
    const riders = [idle(2), idle(1)];
    byScore(riders);

    expect(riders).toEqual([idle(2), idle(1)]);
  });
});
