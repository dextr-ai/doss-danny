import { roundUpToMinuteSeconds } from '../duration';

describe('roundUpToMinuteSeconds', () => {
  it.each([
    [0, 0],
    [1, 60],
    [45, 60],
    [60, 60],
    [60.4, 120],
    [75, 120],
    [120, 120],
    [-5, 0],
  ])('rounds %p seconds up to %p', (input, expected) => {
    expect(roundUpToMinuteSeconds(input)).toBe(expected);
  });
});
