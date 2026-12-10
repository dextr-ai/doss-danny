import config from '../../config';
import { resolveOutboundSmsNumber } from '../outboundSmsNumber';

jest.mock('../../config', () => ({
  __esModule: true,
  default: { DEFAULT_SMS_NUMBER: '' },
}));

const mockConfig = config as unknown as { DEFAULT_SMS_NUMBER: string };

describe('resolveOutboundSmsNumber', () => {
  const hotel = { sms_number: '+15551110000' };

  beforeEach(() => {
    mockConfig.DEFAULT_SMS_NUMBER = '+15559990000';
  });

  it('returns DEFAULT_SMS_NUMBER when the hotel has use_default_sms_number on', () => {
    expect(
      resolveOutboundSmsNumber(hotel, { use_default_sms_number: true }),
    ).toBe('+15559990000');
  });

  it.each([false, undefined])(
    "returns the hotel's own sms_number when use_default_sms_number is %j",
    (useDefaultSmsNumber) => {
      expect(
        resolveOutboundSmsNumber(hotel, {
          use_default_sms_number: useDefaultSmsNumber,
        }),
      ).toBe('+15551110000');
    },
  );

  it("returns the hotel's own sms_number when the hotel has no configuration", () => {
    expect(resolveOutboundSmsNumber(hotel, null)).toBe('+15551110000');
  });

  it("returns the hotel's own sms_number when DEFAULT_SMS_NUMBER is not set", () => {
    mockConfig.DEFAULT_SMS_NUMBER = '';

    expect(
      resolveOutboundSmsNumber(hotel, { use_default_sms_number: true }),
    ).toBe('+15551110000');
  });
});
