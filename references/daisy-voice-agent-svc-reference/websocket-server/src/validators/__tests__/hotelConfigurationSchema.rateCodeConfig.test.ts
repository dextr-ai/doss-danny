/* global describe, expect, it */
import { hotelConfigurationSchema } from '@/validators/hotelConfigurationSchema';

function validate(body: Record<string, unknown>, isUpdate: boolean) {
  return hotelConfigurationSchema.validate(body, {
    context: { isUpdate },
    abortEarly: false,
    stripUnknown: true,
  });
}

describe('hotelConfigurationSchema rate_code_config', () => {
  it('keeps the Cloudbeds public rate plan keys on an update', () => {
    const { error, value } = validate(
      {
        rate_code_config: {
          public_rate_plans: true,
          exclude_rate_plans: [' Breakfast ', 'Non-Refundable'],
        },
      },
      true,
    );

    expect(error).toBeUndefined();
    expect(value).toEqual({
      rate_code_config: {
        public_rate_plans: true,
        exclude_rate_plans: ['Breakfast', 'Non-Refundable'],
      },
    });
  });

  it('keeps them on a create too', () => {
    const { error, value } = validate(
      {
        hotel_id: 'hotel-1',
        rate_code_config: { public_rate_plans: true },
      },
      false,
    );

    expect(error).toBeUndefined();
    expect(value).toEqual({
      hotel_id: 'hotel-1',
      rate_code_config: { public_rate_plans: true },
    });
  });

  it('accepts the switch on alone, without the Opera/StayNTouch allowed list', () => {
    const { error, value } = validate(
      { rate_code_config: { public_rate_plans: true } },
      true,
    );

    expect(error).toBeUndefined();
    expect(value).toEqual({
      rate_code_config: { public_rate_plans: true },
    });
  });

  it.each([
    ['nothing', {}],
    ['the switch off', { public_rate_plans: false }],
    ['only promo codes', { promo_codes: ['APP10'] }],
  ])(
    'still requires the allowed list with %s (StayNTouch would read it as every rate code)',
    (_label, rateCodeConfig) => {
      const { error } = validate({ rate_code_config: rateCodeConfig }, true);

      expect(error?.message).toContain(
        'rate_code_config.allowed is required unless public_rate_plans is true',
      );
    },
  );

  it('still keeps and uppercases the allowed and full_deposit lists', () => {
    const { error, value } = validate(
      { rate_code_config: { allowed: ['bar'], full_deposit: ['advp'] } },
      true,
    );

    expect(error).toBeUndefined();
    expect(value).toEqual({
      rate_code_config: { allowed: ['BAR'], full_deposit: ['ADVP'] },
    });
  });

  it.each([
    [
      'a non-boolean switch',
      { public_rate_plans: 'yes please' },
      'rate_code_config.public_rate_plans must be a boolean',
    ],
    [
      'a non-array exclusion list',
      { exclude_rate_plans: 'Breakfast' },
      'rate_code_config.exclude_rate_plans must be an array of strings',
    ],
    [
      'a blank excluded name',
      { exclude_rate_plans: ['  '] },
      'rate_code_config.exclude_rate_plans cannot contain a blank name',
    ],
  ])('rejects %s', (_label, rateCodeConfig, message) => {
    const { error } = validate({ rate_code_config: rateCodeConfig }, true);

    expect(error?.message).toContain(message);
  });

  it('keeps the allowed Cloudbeds promo codes, trimmed', () => {
    const { error, value } = validate(
      {
        rate_code_config: {
          public_rate_plans: true,
          promo_codes: [' APP10 '],
        },
      },
      true,
    );

    expect(error).toBeUndefined();
    expect(value).toEqual({
      rate_code_config: {
        public_rate_plans: true,
        promo_codes: ['APP10'],
      },
    });
  });

  it.each([
    [
      'a non-array promo code list',
      { promo_codes: 'APP10' },
      'rate_code_config.promo_codes must be an array of strings',
    ],
    [
      'a blank promo code',
      { promo_codes: [' '] },
      'rate_code_config.promo_codes cannot contain a blank code',
    ],
  ])('rejects %s', (_label, rateCodeConfig, message) => {
    const { error } = validate({ rate_code_config: rateCodeConfig }, true);

    expect(error?.message).toContain(message);
  });

  it('accepts null to clear it', () => {
    const { error, value } = validate({ rate_code_config: null }, true);

    expect(error).toBeUndefined();
    expect(value).toEqual({ rate_code_config: null });
  });
});
