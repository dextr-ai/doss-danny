/* global describe, expect, it */
import { hotelConfigurationSchema } from '@/validators/hotelConfigurationSchema';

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

function withBusinessInquirySms(businessInquirySms: unknown) {
  return {
    call_forwarding_configuration: {
      ...FORWARDING,
      business_inquiry_sms: businessInquirySms,
    },
  };
}

describe.each([
  ['create', false],
  ['update', true],
])(
  'hotelConfigurationSchema call_forwarding_configuration.business_inquiry_sms (%s)',
  (_label, isUpdate) => {
    it('keeps the staff numbers, trimmed', () => {
      const { error, value } = validate(
        withBusinessInquirySms({
          enabled: true,
          to: [' +18285550101 ', '+18285550102'],
        }),
        isUpdate,
      );

      expect(error).toBeUndefined();
      expect(value.call_forwarding_configuration).toEqual({
        ...FORWARDING,
        business_inquiry_sms: {
          enabled: true,
          to: ['+18285550101', '+18285550102'],
        },
      });
    });

    it('accepts it switched off without numbers', () => {
      const { error, value } = validate(
        withBusinessInquirySms({ enabled: false }),
        isUpdate,
      );

      expect(error).toBeUndefined();
      expect(value.call_forwarding_configuration.business_inquiry_sms).toEqual({
        enabled: false,
        to: [],
      });
    });

    it('accepts null, and a configuration without it stays as it was', () => {
      expect(
        validate(withBusinessInquirySms(null), isUpdate).error,
      ).toBeUndefined();

      const { error, value } = validate(
        { call_forwarding_configuration: FORWARDING },
        isUpdate,
      );
      expect(error).toBeUndefined();
      expect(value.call_forwarding_configuration).toEqual(FORWARDING);
    });

    it.each([
      [
        'a number without +country code',
        { enabled: true, to: ['828-555-0101'] },
        'business_inquiry_sms.to numbers must be in E.164 format (e.g. +14155551234)',
      ],
      [
        'an empty number',
        { enabled: true, to: [''] },
        'business_inquiry_sms.to numbers cannot be empty',
      ],
      [
        'a number listed twice',
        { enabled: true, to: ['+18285550101', '+18285550101'] },
        'business_inquiry_sms.to lists a number more than once',
      ],
      [
        'more than 5 numbers',
        {
          enabled: true,
          to: [1, 2, 3, 4, 5, 6].map((n) => `+1828555010${n}`),
        },
        'business_inquiry_sms.to can have at most 5 numbers',
      ],
      [
        'no numbers while enabled',
        { enabled: true, to: [] },
        'business_inquiry_sms.to needs at least one number when enabled',
      ],
      [
        'no to while enabled',
        { enabled: true },
        'business_inquiry_sms.to needs at least one number when enabled',
      ],
      [
        'to that is not a list',
        { enabled: true, to: '+18285550101' },
        'business_inquiry_sms.to must be an array of phone numbers',
      ],
      [
        'enabled written as a string',
        { enabled: 'true', to: ['+18285550101'] },
        'business_inquiry_sms.enabled must be true or false',
      ],
      [
        'no enabled',
        { to: ['+18285550101'] },
        'business_inquiry_sms.enabled is required',
      ],
      [
        'a list instead of an object',
        ['+18285550101'],
        'business_inquiry_sms must be a JSON object',
      ],
    ])('rejects %s', (_case, businessInquirySms, message) => {
      const { error } = validate(
        withBusinessInquirySms(businessInquirySms),
        isUpdate,
      );

      expect(error?.details.map((d) => d.message)).toContain(message);
    });
  },
);
