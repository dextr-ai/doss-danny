/* global describe, expect, it */
import { hotelConfigurationSchema } from '@/validators/hotelConfigurationSchema';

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

function withRanges(ranges: unknown) {
  return {
    length_of_stay_discount_policy: {
      enabled: true,
      rules: [
        {
          min_nights: 3,
          max_nights: 3,
          discount_type: 'percentage',
          discount_value: 15,
          excluded_night_ranges: ranges,
        },
      ],
    },
  };
}

describe.each([
  ['create', false],
  ['update', true],
])(
  'hotelConfigurationSchema length_of_stay_discount_policy excluded_night_ranges (%s)',
  (_label, isUpdate) => {
    it('keeps valid ranges', () => {
      const ranges = [
        { start_date: '2027-05-28', end_date: '2027-05-30' },
        { start_date: '2027-07-04', end_date: '2027-07-04' },
      ];
      const { error, value } = validate(withRanges(ranges), isUpdate);

      expect(error).toBeUndefined();
      expect(
        value.length_of_stay_discount_policy.rules[0].excluded_night_ranges,
      ).toEqual(ranges);
    });

    it('rejects a date not in YYYY-MM-DD', () => {
      const { error } = validate(
        withRanges([{ start_date: '05/28/2027', end_date: '2027-05-30' }]),
        isUpdate,
      );

      expect(error?.message).toContain(
        'excluded_night_ranges start_date must be YYYY-MM-DD',
      );
    });

    it('rejects a range whose start is after its end', () => {
      const { error } = validate(
        withRanges([{ start_date: '2027-05-30', end_date: '2027-05-28' }]),
        isUpdate,
      );

      expect(error?.message).toContain(
        'excluded_night_ranges start_date must be on or before end_date',
      );
    });

    it('rejects a range with a missing end_date', () => {
      const { error } = validate(
        withRanges([{ start_date: '2027-05-28' }]),
        isUpdate,
      );

      expect(error?.message).toContain(
        'excluded_night_ranges end_date is required',
      );
    });
  },
);

function withMaxStayNights(maxStayNights: unknown) {
  const body = withRanges([]);
  body.length_of_stay_discount_policy.rules[0] = {
    ...body.length_of_stay_discount_policy.rules[0],
    max_stay_nights: maxStayNights,
  } as (typeof body.length_of_stay_discount_policy.rules)[0];
  return body;
}

describe.each([
  ['create', false],
  ['update', true],
])(
  'hotelConfigurationSchema length_of_stay_discount_policy max_stay_nights (%s)',
  (_label, isUpdate) => {
    it('keeps a valid max_stay_nights', () => {
      const { error, value } = validate(withMaxStayNights(6), isUpdate);

      expect(error).toBeUndefined();
      expect(
        value.length_of_stay_discount_policy.rules[0].max_stay_nights,
      ).toBe(6);
    });

    it('rejects a max_stay_nights below 1', () => {
      const { error } = validate(withMaxStayNights(0), isUpdate);

      expect(error?.message).toContain('max_stay_nights must be at least 1');
    });
  },
);
