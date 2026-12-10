/* global describe, expect, it */
import { hotelConfigurationSchema } from '@/validators/hotelConfigurationSchema';

const FORWARDING = {
  enabled: true,
  default_phone_number: '+18285550100',
  rules: [],
};
const HEATHER = {
  key: 'heather',
  name: 'Heather Hunter',
  phone_number: '+18285550101',
  enabled: true,
};
const JUSTIN = {
  key: 'justin',
  name: 'Justin',
  phone_number: '+18285550102',
  enabled: true,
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

function withNamedContacts(namedContacts: unknown) {
  return {
    call_forwarding_configuration: {
      ...FORWARDING,
      named_contacts: namedContacts,
    },
  };
}

describe.each([
  ['create', false],
  ['update', true],
])(
  'hotelConfigurationSchema call_forwarding_configuration.named_contacts (%s)',
  (_label, isUpdate) => {
    it('keeps the contacts, trimmed, with the key lowercased', () => {
      const { error, value } = validate(
        withNamedContacts([
          {
            key: ' Heather ',
            name: ' Heather Hunter ',
            phone_number: ' +18285550101 ',
            enabled: true,
            fallback_message: ' Heather is on another call. ',
            extra: 'dropped',
          },
          JUSTIN,
        ]),
        isUpdate,
      );

      expect(error).toBeUndefined();
      expect(value.call_forwarding_configuration).toEqual({
        ...FORWARDING,
        named_contacts: [
          { ...HEATHER, fallback_message: 'Heather is on another call.' },
          JUSTIN,
        ],
      });
    });

    it('accepts null and an empty list, and a configuration without it stays as it was', () => {
      expect(validate(withNamedContacts(null), isUpdate).error).toBeUndefined();
      expect(validate(withNamedContacts([]), isUpdate).error).toBeUndefined();

      const { error, value } = validate(
        { call_forwarding_configuration: FORWARDING },
        isUpdate,
      );
      expect(error).toBeUndefined();
      expect(value.call_forwarding_configuration).toEqual(FORWARDING);
    });

    it.each([
      [
        'a number not in E.164',
        [{ ...HEATHER, phone_number: '828-555-0101' }],
        'named_contacts[].phone_number must be in E.164 format (e.g. +14155551234)',
      ],
      [
        'a missing number',
        [{ ...HEATHER, phone_number: undefined }],
        'named_contacts[].phone_number is required',
      ],
      [
        'a key with spaces',
        [{ ...HEATHER, key: 'heather hunter' }],
        'named_contacts[].key must be 1 to 40 letters, digits, "_" or "-" (e.g. "heather")',
      ],
      [
        'a blank name',
        [{ ...HEATHER, name: '  ' }],
        'named_contacts[].name cannot be empty',
      ],
      [
        'enabled as a string',
        [{ ...HEATHER, enabled: 'true' }],
        'named_contacts[].enabled must be true or false',
      ],
      [
        'a missing enabled',
        [{ ...HEATHER, enabled: undefined }],
        'named_contacts[].enabled is required',
      ],
      [
        'a fallback message over 1000 characters',
        [{ ...HEATHER, fallback_message: 'x'.repeat(1001) }],
        'named_contacts[].fallback_message must be at most 1000 characters',
      ],
      [
        'the same key twice, in other case',
        [HEATHER, { ...JUSTIN, key: 'HEATHER' }],
        'named_contacts: "heather" is the key or name of more than one person',
      ],
      [
        "one person's name as another's key",
        [HEATHER, { ...JUSTIN, name: 'Heather' }],
        'named_contacts: "heather" is the key or name of more than one person',
      ],
      [
        'the same name twice',
        [HEATHER, { ...JUSTIN, name: 'heather  HUNTER' }],
        'named_contacts: "heather hunter" is the key or name of more than one person',
      ],
      [
        'an entry that is not an object',
        ['heather'],
        'each named_contacts entry must be a JSON object',
      ],
      [
        'more than 10 people',
        Array.from({ length: 11 }, (_, i) => ({
          ...HEATHER,
          key: `p${i}`,
          name: `Person ${i}`,
        })),
        'named_contacts can have at most 10 people',
      ],
    ])('rejects %s', (_label, contacts, message) => {
      const { error } = validate(withNamedContacts(contacts), isUpdate);

      expect(error?.details.map((detail) => detail.message)).toContain(message);
    });

    it('rejects named_contacts that is not a list', () => {
      const { error } = validate(
        withNamedContacts({ heather: HEATHER }),
        isUpdate,
      );

      expect(error?.details.map((detail) => detail.message)).toContain(
        'named_contacts must be an array',
      );
    });

    it('lets a person use their own name as their key', () => {
      const { error } = validate(
        withNamedContacts([{ ...JUSTIN, key: 'justin', name: 'Justin' }]),
        isUpdate,
      );

      expect(error).toBeUndefined();
    });
  },
);

it('a partial update with only named_contacts validates without the rules', () => {
  const { error, value } = validate(
    { call_forwarding_configuration: { named_contacts: [HEATHER] } },
    true,
  );

  expect(error).toBeUndefined();
  expect(value.call_forwarding_configuration).toEqual({
    named_contacts: [HEATHER],
  });
});
