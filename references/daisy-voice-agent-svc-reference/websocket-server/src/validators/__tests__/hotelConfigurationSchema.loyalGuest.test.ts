/* global describe, expect, it */
import { hotelConfigurationSchema } from '@/validators/hotelConfigurationSchema';

const HOTEL_A = 'a1850000-0000-4000-8000-000000000001';
const HOTEL_B = 'a1850000-0000-4000-8000-000000000002';
const FORWARDING = {
  enabled: true,
  default_phone_number: '+18285550100',
  rules: [],
};

function validate(body: Record<string, unknown>, isUpdate: boolean) {
  return hotelConfigurationSchema.validate(
    isUpdate ? body : { hotel_id: 'hotel-1', ...body },
    {
      context: { isUpdate },
      abortEarly: false,
      stripUnknown: true,
    },
  );
}

function withLoyalGuest(loyalGuest: unknown) {
  return {
    call_forwarding_configuration: { ...FORWARDING, loyal_guest: loyalGuest },
  };
}

describe.each([
  ['create', false],
  ['update', true],
])(
  'hotelConfigurationSchema call_forwarding_configuration.loyal_guest (%s)',
  (_label, isUpdate) => {
    it('keeps every setting, with the hotel ids trimmed and lowercased', () => {
      const { error, value } = validate(
        withLoyalGuest({
          enabled: true,
          min_stays: 3,
          sister_hotel_ids: [` ${HOTEL_A.toUpperCase()} `, HOTEL_B],
          include_current_stay: false,
          extra: 'dropped',
        }),
        isUpdate,
      );

      expect(error).toBeUndefined();
      expect(value.call_forwarding_configuration).toEqual({
        ...FORWARDING,
        loyal_guest: {
          enabled: true,
          min_stays: 3,
          sister_hotel_ids: [HOTEL_A, HOTEL_B],
          include_current_stay: false,
        },
      });
    });

    it('accepts just enabled, null, and a configuration without it', () => {
      const { error, value } = validate(
        withLoyalGuest({ enabled: true }),
        isUpdate,
      );
      expect(error).toBeUndefined();
      expect(value.call_forwarding_configuration.loyal_guest).toEqual({
        enabled: true,
      });

      expect(validate(withLoyalGuest(null), isUpdate).error).toBeUndefined();
      expect(
        validate({ call_forwarding_configuration: FORWARDING }, isUpdate).value
          .call_forwarding_configuration,
      ).toEqual(FORWARDING);
    });

    it.each([
      [{}, 'loyal_guest.enabled is required'],
      [{ enabled: 'yes' }, 'loyal_guest.enabled must be true or false'],
      [
        { enabled: true, min_stays: 0 },
        'loyal_guest.min_stays must be at least 1',
      ],
      [
        { enabled: true, min_stays: 101 },
        'loyal_guest.min_stays must be at most 100',
      ],
      [
        { enabled: true, min_stays: 2.5 },
        'loyal_guest.min_stays must be a whole number',
      ],
      [
        { enabled: true, min_stays: '6' },
        'loyal_guest.min_stays must be a whole number',
      ],
      [
        { enabled: true, sister_hotel_ids: [316912] },
        'loyal_guest.sister_hotel_ids must be Daisy hotel ids (uuid)',
      ],
      [
        { enabled: true, sister_hotel_ids: ['316912'] },
        'loyal_guest.sister_hotel_ids must be Daisy hotel ids (uuid)',
      ],
      [
        { enabled: true, sister_hotel_ids: [HOTEL_A, HOTEL_A.toUpperCase()] },
        'loyal_guest.sister_hotel_ids lists the same hotel more than once',
      ],
      [
        { enabled: true, sister_hotel_ids: HOTEL_A },
        'loyal_guest.sister_hotel_ids must be a list of hotel ids',
      ],
      [
        { enabled: true, include_current_stay: 'no' },
        'loyal_guest.include_current_stay must be true or false',
      ],
      ['on', 'loyal_guest must be a JSON object'],
    ])('rejects %j', (loyalGuest, message) => {
      const { error } = validate(withLoyalGuest(loyalGuest), isUpdate);

      expect(error?.details.map((detail) => detail.message)).toContain(message);
    });

    it('rejects more than 10 sister hotels', () => {
      const ids = Array.from(
        { length: 11 },
        (_, i) =>
          `a1850000-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`,
      );

      const { error } = validate(
        withLoyalGuest({ enabled: true, sister_hotel_ids: ids }),
        isUpdate,
      );

      expect(error?.details.map((detail) => detail.message)).toContain(
        'loyal_guest.sister_hotel_ids can have at most 10 hotels',
      );
    });
  },
);

it('accepts loyal_guest on its own in an update', () => {
  const { error, value } = validate(
    { call_forwarding_configuration: { loyal_guest: { enabled: true } } },
    true,
  );

  expect(error).toBeUndefined();
  expect(value.call_forwarding_configuration).toEqual({
    loyal_guest: { enabled: true },
  });
});
