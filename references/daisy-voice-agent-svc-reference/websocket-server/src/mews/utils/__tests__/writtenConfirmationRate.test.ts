/* global describe, expect, it */
import { isWrittenConfirmationRate } from '@/mews/utils/writtenConfirmationRate';

const CONFIG = { book_without_payment: { rates: ['FF', 'FFiF'] } };

describe('isWrittenConfirmationRate', () => {
  it.each([
    ['its short name', { shortName: 'FF', name: 'Fully Flexible' }],
    ['its short name in another case', { shortName: 'ffif' }],
    ['its id', { id: 'FF' }],
  ])('matches a listed rate by %s', (_label, rate) => {
    expect(isWrittenConfirmationRate(CONFIG, rate)).toBe(true);
  });

  it('matches a rate listed by name, ignoring case and extra spaces', () => {
    expect(
      isWrittenConfirmationRate(
        { book_without_payment: { rates: ['Fully Flexible'] } },
        { shortName: 'FF', name: ' fully  flexible ' },
      ),
    ).toBe(true);
  });

  it('does not match an unlisted rate', () => {
    expect(
      isWrittenConfirmationRate(CONFIG, {
        id: 'rate-ne',
        shortName: 'NE',
        name: 'Nicht Erstattbar',
      }),
    ).toBe(false);
  });

  it.each([
    ['no rate_code_config', null],
    ['no book_without_payment', { full_deposit: ['NE'] }],
  ])('matches nothing with %s', (_label, config) => {
    expect(isWrittenConfirmationRate(config, { shortName: 'FF' })).toBe(false);
  });

  it('never matches a blank identifier', () => {
    expect(
      isWrittenConfirmationRate(CONFIG, { shortName: '', name: '  ' }),
    ).toBe(false);
  });
});
