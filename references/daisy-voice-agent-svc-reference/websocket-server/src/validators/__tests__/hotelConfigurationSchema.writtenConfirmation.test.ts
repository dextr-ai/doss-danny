/* global describe, expect, it */
import { hotelConfigurationSchema } from '@/validators/hotelConfigurationSchema';

function validate(rateCodeConfig: Record<string, unknown>) {
  return hotelConfigurationSchema.validate(
    { rate_code_config: rateCodeConfig },
    { context: { isUpdate: true }, abortEarly: false, stripUnknown: true },
  );
}

describe('hotelConfigurationSchema rate_code_config.book_without_payment', () => {
  it('keeps the rates as written, beside full_deposit, without an allowed list', () => {
    const { error, value } = validate({
      full_deposit: ['NE', 'NeiF', 'ONE'],
      book_without_payment: {
        rates: [' FF ', 'FFiF'],
        send_mews_confirmation_email: true,
      },
    });

    expect(error).toBeUndefined();
    expect(value.rate_code_config).toEqual({
      full_deposit: ['NE', 'NEIF', 'ONE'],
      book_without_payment: {
        rates: ['FF', 'FFiF'],
        send_mews_confirmation_email: true,
      },
    });
  });

  it.each([
    [{}, 'rate_code_config.book_without_payment.rates is required'],
    [
      { rates: [] },
      'rate_code_config.book_without_payment.rates must name at least one rate',
    ],
    [
      { rates: [''] },
      'rate_code_config.book_without_payment.rates cannot contain a blank rate',
    ],
  ])('refuses %j', (setting, message) => {
    const { error } = validate({ book_without_payment: setting });

    expect(error?.details.map((d) => d.message)).toContain(message);
  });
});
