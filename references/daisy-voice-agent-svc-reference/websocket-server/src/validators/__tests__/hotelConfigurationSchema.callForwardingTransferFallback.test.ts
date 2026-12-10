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

describe.each([
  ['create', false],
  ['update', true],
])(
  'hotelConfigurationSchema call_forwarding_configuration.transfer_fallback (%s)',
  (_label, isUpdate) => {
    it('keeps transfer_fallback with a trimmed message', () => {
      const { error, value } = validate(
        {
          call_forwarding_configuration: {
            ...FORWARDING,
            transfer_fallback: {
              enabled: true,
              message: '  The manager will call you back.  ',
            },
          },
        },
        isUpdate,
      );

      expect(error).toBeUndefined();
      expect(value.call_forwarding_configuration).toEqual({
        ...FORWARDING,
        transfer_fallback: {
          enabled: true,
          message: 'The manager will call you back.',
        },
      });
    });

    it('leaves a configuration without transfer_fallback as it was', () => {
      const { error, value } = validate(
        { call_forwarding_configuration: FORWARDING },
        isUpdate,
      );

      expect(error).toBeUndefined();
      expect(value.call_forwarding_configuration).toEqual(FORWARDING);
    });

    it.each([
      ['null', null],
      ['switched off', { enabled: false }],
      ['on with a blank message', { enabled: true, message: '' }],
      ['on with a null message', { enabled: true, message: null }],
    ])('accepts transfer_fallback %s', (_name, transferFallback) => {
      const { error } = validate(
        {
          call_forwarding_configuration: {
            ...FORWARDING,
            transfer_fallback: transferFallback,
          },
        },
        isUpdate,
      );

      expect(error).toBeUndefined();
    });

    it('drops unknown keys inside transfer_fallback', () => {
      const { error, value } = validate(
        {
          call_forwarding_configuration: {
            ...FORWARDING,
            transfer_fallback: { enabled: true, end_call: true },
          },
        },
        isUpdate,
      );

      expect(error).toBeUndefined();
      expect(value.call_forwarding_configuration.transfer_fallback).toEqual({
        enabled: true,
      });
    });

    it.each([
      [
        'a string for enabled',
        { enabled: 'true' },
        'transfer_fallback.enabled must be true or false',
      ],
      [
        'no enabled',
        { message: 'Call back soon.' },
        'transfer_fallback.enabled is required',
      ],
      [
        'a message that is not a string',
        { enabled: true, message: 42 },
        'transfer_fallback.message must be a string',
      ],
      [
        'a message over 1000 characters',
        { enabled: true, message: 'a'.repeat(1001) },
        'transfer_fallback.message must be at most 1000 characters',
      ],
      ['not an object', true, 'transfer_fallback must be a JSON object'],
    ])('rejects %s', (_name, transferFallback, expectedMessage) => {
      const { error } = validate(
        {
          call_forwarding_configuration: {
            ...FORWARDING,
            transfer_fallback: transferFallback,
          },
        },
        isUpdate,
      );

      expect(error?.details.map((d) => d.message)).toContain(expectedMessage);
    });
  },
);
