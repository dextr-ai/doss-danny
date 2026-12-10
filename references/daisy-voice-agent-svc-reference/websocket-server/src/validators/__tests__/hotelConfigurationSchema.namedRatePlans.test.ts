/* global describe, expect, it */
import { hotelConfigurationSchema } from '@/validators/hotelConfigurationSchema';

function validate(body: Record<string, unknown>, isUpdate: boolean) {
  return hotelConfigurationSchema.validate(body, {
    context: { isUpdate },
    abortEarly: false,
    stripUnknown: true,
  });
}

describe('hotelConfigurationSchema rate_code_config named Cloudbeds rate plans', () => {
  it.each([true, false])(
    "keeps The Marlo's config (isUpdate %s), trimming names and uppercasing full_deposit",
    (isUpdate) => {
      const { error, value } = validate(
        {
          ...(!isUpdate && { hotel_id: 'hotel-1' }),
          rate_code_config: {
            public_rate_plans: true,
            include_rate_plans: [
              'Book Direct ',
              'Book Now, Pay Now  - Non Refundable',
              'Cyber November Deal: Save 40% at the Marlo Solvang (Non-Refundable)',
            ],
            quote_all_rate_plans: true,
            full_deposit: [
              'Book Now, Pay Now - Non Refundable',
              'Cyber November Deal: Save 40% at the Marlo Solvang (Non-Refundable)',
            ],
          },
        },
        isUpdate,
      );

      expect(error).toBeUndefined();
      expect(value.rate_code_config).toEqual({
        public_rate_plans: true,
        include_rate_plans: [
          'Book Direct',
          'Book Now, Pay Now  - Non Refundable',
          'Cyber November Deal: Save 40% at the Marlo Solvang (Non-Refundable)',
        ],
        quote_all_rate_plans: true,
        full_deposit: [
          'BOOK NOW, PAY NOW - NON REFUNDABLE',
          'CYBER NOVEMBER DEAL: SAVE 40% AT THE MARLO SOLVANG (NON-REFUNDABLE)',
        ],
      });
    },
  );

  it.each([
    [
      'include_rate_plans without public_rate_plans',
      { allowed: ['BAR'], include_rate_plans: ['Book Direct'] },
      'rate_code_config.include_rate_plans needs public_rate_plans: true',
    ],
    [
      'quote_all_rate_plans without public_rate_plans',
      { allowed: ['BAR'], quote_all_rate_plans: true },
      'rate_code_config.quote_all_rate_plans needs public_rate_plans: true',
    ],
    [
      'an empty include list',
      { public_rate_plans: true, include_rate_plans: [] },
      'rate_code_config.include_rate_plans must name at least one rate plan',
    ],
    [
      'a blank included name',
      { public_rate_plans: true, include_rate_plans: [' '] },
      'rate_code_config.include_rate_plans cannot contain a blank name',
    ],
    [
      'a non-boolean quote_all_rate_plans',
      { public_rate_plans: true, quote_all_rate_plans: 'yes' },
      'rate_code_config.quote_all_rate_plans must be a boolean',
    ],
  ])('rejects %s', (_label, rateCodeConfig, message) => {
    const { error } = validate({ rate_code_config: rateCodeConfig }, true);

    expect(error?.message).toContain(message);
  });

  it('still keeps the StayNTouch config as before', () => {
    const { error, value } = validate(
      { rate_code_config: { allowed: ['RACK1'], full_deposit: ['advp'] } },
      true,
    );

    expect(error).toBeUndefined();
    expect(value).toEqual({
      rate_code_config: { allowed: ['RACK1'], full_deposit: ['ADVP'] },
    });
  });
});

describe('hotelConfigurationSchema rate_code_config Cloudbeds tax settings', () => {
  it("keeps The Marlo's tax settings next to its rate plan keys", () => {
    const { error, value } = validate(
      {
        rate_code_config: {
          public_rate_plans: true,
          include_rate_plans: ['Book Direct'],
          exclude_tax_fee_ids: [' tax:65422617657495 ', 'fee:195645528252589'],
          tax_rounding: 'nearest',
        },
      },
      true,
    );

    expect(error).toBeUndefined();
    expect(value.rate_code_config).toEqual({
      public_rate_plans: true,
      include_rate_plans: ['Book Direct'],
      exclude_tax_fee_ids: ['tax:65422617657495', 'fee:195645528252589'],
      tax_rounding: 'nearest',
    });
  });

  it.each([
    ['the excluded ids', { exclude_tax_fee_ids: ['tax:65422617657495'] }],
    ['the included ids', { include_tax_fee_ids: ['tax:830198'] }],
    ['the rounding', { tax_rounding: 'truncate' }],
  ])(
    'accepts %s alone, for a Cloudbeds hotel on its default plan',
    (_label, rateCodeConfig) => {
      const { error, value } = validate(
        { rate_code_config: rateCodeConfig },
        true,
      );

      expect(error).toBeUndefined();
      expect(value.rate_code_config).toEqual(rateCodeConfig);
    },
  );

  it.each([
    [
      'an unknown rounding',
      { public_rate_plans: true, tax_rounding: 'up' },
      "rate_code_config.tax_rounding must be 'truncate' or 'nearest'",
    ],
    [
      'a bare id, without tax: or fee:',
      { public_rate_plans: true, exclude_tax_fee_ids: ['65422617657495'] },
      "rate_code_config.exclude_tax_fee_ids entries must be 'tax:<taxID>' or 'fee:<feeID>'",
    ],
    [
      'a name instead of an id',
      {
        public_rate_plans: true,
        exclude_tax_fee_ids: ['tax:Lodging Tax 2024'],
      },
      "rate_code_config.exclude_tax_fee_ids entries must be 'tax:<taxID>' or 'fee:<feeID>'",
    ],
    [
      'a non-array id list',
      { public_rate_plans: true, exclude_tax_fee_ids: 'tax:65422617657495' },
      'rate_code_config.exclude_tax_fee_ids must be an array of strings',
    ],
  ])('rejects %s', (_label, rateCodeConfig, message) => {
    const { error } = validate({ rate_code_config: rateCodeConfig }, true);

    expect(error?.message).toContain(message);
  });
});

describe('hotelConfigurationSchema pet_fee_configuration.cloudbeds_item_id', () => {
  it('keeps the Cloudbeds pet fee item id on a create', () => {
    const { error, value } = validate(
      {
        hotel_id: 'hotel-1',
        pet_fee_configuration: {
          strategy: 'per_night_per_pet',
          fee_amount: 51.3,
          max_pets_per_room: 2,
          cloudbeds_item_id: ' 60954694586509 ',
        },
      },
      false,
    );

    expect(error).toBeUndefined();
    expect(value.pet_fee_configuration).toEqual({
      strategy: 'per_night_per_pet',
      fee_amount: 51.3,
      max_pets_per_room: 2,
      cloudbeds_item_id: '60954694586509',
    });
  });

  it('keeps it on an update, and allows clearing it', () => {
    const { error, value } = validate(
      { pet_fee_configuration: { cloudbeds_item_id: '60954694586509' } },
      true,
    );
    expect(error).toBeUndefined();
    expect(value.pet_fee_configuration).toEqual({
      cloudbeds_item_id: '60954694586509',
    });

    const cleared = validate(
      { pet_fee_configuration: { cloudbeds_item_id: null } },
      true,
    );
    expect(cleared.error).toBeUndefined();
  });

  it('rejects a non-string item id', () => {
    const { error } = validate(
      {
        pet_fee_configuration: {
          strategy: 'per_night_per_pet',
          fee_amount: 51.3,
          cloudbeds_item_id: 60954694586509,
        },
      },
      true,
    );

    expect(error?.message).toContain('cloudbeds_item_id must be a string');
  });
});
