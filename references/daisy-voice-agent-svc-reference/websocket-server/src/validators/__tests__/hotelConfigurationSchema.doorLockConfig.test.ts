/* global describe, expect, it */
import { hotelConfigurationSchema } from '@/validators/hotelConfigurationSchema';

const SHARED_LINK =
  'https://www.dropbox.com/scl/fi/abc123/Lockbox%20Log.xlsm?rlkey=k&dl=0';

function validateUpdate(body: Record<string, unknown>) {
  return hotelConfigurationSchema.validate(body, {
    context: { isUpdate: true },
    abortEarly: false,
    stripUnknown: true,
  });
}

describe('hotelConfigurationSchema door_lock_config', () => {
  it('accepts a Dropbox lockbox log and keeps the existing door-lock keys', () => {
    const doorLockConfig = {
      source_of_truth: 'daisy',
      door_lock_custom_field: 'door_code',
      lockbox_log: { provider: 'dropbox_excel', shared_link: SHARED_LINK },
    };

    const { error, value } = validateUpdate({
      door_lock_config: doorLockConfig,
    });

    expect(error).toBeUndefined();
    expect(value.door_lock_config).toEqual(doorLockConfig);
  });

  it('allows clearing the lockbox log or the whole door_lock_config', () => {
    expect(
      validateUpdate({ door_lock_config: { lockbox_log: null } }).error,
    ).toBeUndefined();
    expect(validateUpdate({ door_lock_config: null }).error).toBeUndefined();
  });

  it.each([
    [
      'an unknown provider',
      { provider: 'onedrive', shared_link: SHARED_LINK },
      'door_lock_config.lockbox_log.provider must be dropbox_excel',
    ],
    [
      'a link that is not on Dropbox',
      {
        provider: 'dropbox_excel',
        shared_link: 'https://example.com/www.dropbox.com/log.xlsm',
      },
      'must be a Dropbox shared link',
    ],
    [
      'a plain-http link',
      {
        provider: 'dropbox_excel',
        shared_link: 'http://www.dropbox.com/scl/fi/abc123/log.xlsm',
      },
      'must be a Dropbox shared link',
    ],
    [
      'no shared_link',
      { provider: 'dropbox_excel' },
      'door_lock_config.lockbox_log.shared_link is required',
    ],
  ])('rejects %s', (_case, lockboxLog, message) => {
    const { error } = validateUpdate({
      door_lock_config: { lockbox_log: lockboxLog },
    });

    expect(
      error?.details.map((detail) => detail.message).join(' | '),
    ).toContain(message);
  });

  describe('room_number_overrides', () => {
    function overridesError(overrides: unknown): string | undefined {
      return validateUpdate({
        door_lock_config: { room_number_overrides: overrides },
      })
        .error?.details.map((detail) => detail.message)
        .join(' | ');
    }

    it('accepts room names mapped to room numbers, trimming the numbers', () => {
      const { error, value } = validateUpdate({
        door_lock_config: {
          lockbox_log: { provider: 'dropbox_excel', shared_link: SHARED_LINK },
          room_number_overrides: {
            'Freya Accessible King Retreat': ' 19 ',
            'Garden Cottage': 'C2',
          },
        },
      });

      expect(error).toBeUndefined();
      expect(value.door_lock_config).toEqual({
        lockbox_log: { provider: 'dropbox_excel', shared_link: SHARED_LINK },
        room_number_overrides: {
          'Freya Accessible King Retreat': '19',
          'Garden Cottage': 'C2',
        },
      });
    });

    it('accepts an empty map, null to clear it, and the most rooms allowed', () => {
      expect(overridesError({})).toBeUndefined();
      expect(overridesError(null)).toBeUndefined();
      expect(
        overridesError(
          Object.fromEntries(
            Array.from({ length: 200 }, (_, i) => [`Room ${i}`, String(i)]),
          ),
        ),
      ).toBeUndefined();
    });

    it.each([
      ['an array', ['Freya Accessible King Retreat'], 'must be a JSON object'],
      ['a string', 'Freya=19', 'must be a JSON object'],
      ['a number as the room number', { Freya: 19 }, 'values must be strings'],
      ['a blank room number', { Freya: '   ' }, 'values cannot be blank'],
      ['a null room number', { Freya: null }, 'values must be strings'],
      [
        'a room number over 20 characters',
        { Freya: 'x'.repeat(21) },
        'values must be at most 20 characters',
      ],
      ['a blank room name', { '  ': '19' }, 'room names cannot be blank'],
      [
        'a room name over 100 characters',
        { ['x'.repeat(101)]: '19' },
        'room names must be at most 100 characters',
      ],
      [
        'the same room name twice, ignoring case and spaces',
        {
          'Freya Accessible King Retreat': '19',
          ' FREYA accessible king retreat': '20',
        },
        'lists "FREYA accessible king retreat" more than once',
      ],
      [
        'more than 200 rooms',
        Object.fromEntries(
          Array.from({ length: 201 }, (_, i) => [`Room ${i}`, String(i)]),
        ),
        'can have at most 200 rooms',
      ],
    ])('rejects %s', (_case, overrides, message) => {
      expect(overridesError(overrides)).toContain(message);
    });
  });

  it('rejects an unknown source_of_truth', () => {
    const { error } = validateUpdate({
      door_lock_config: { source_of_truth: 'remotelock' },
    });

    expect(error?.message).toContain(
      'door_lock_config.source_of_truth must be daisy or alfred',
    );
  });

  describe('lockbox_balance_policy', () => {
    it.each([['refuse'], ['allow_with_note'], [null]])(
      'accepts %j and keeps it',
      (policy) => {
        const { error, value } = validateUpdate({
          door_lock_config: { lockbox_balance_policy: policy },
        });

        expect(error).toBeUndefined();
        expect(value.door_lock_config).toEqual({
          lockbox_balance_policy: policy,
        });
      },
    );

    it.each([['allow'], [''], [true]])('rejects %j', (policy) => {
      const { error } = validateUpdate({
        door_lock_config: { lockbox_balance_policy: policy },
      });

      expect(error?.message).toContain(
        'door_lock_config.lockbox_balance_policy must be refuse or allow_with_note',
      );
    });
  });

  describe('code_sms', () => {
    it('accepts it on, with instructions trimmed', () => {
      const { error, value } = validateUpdate({
        door_lock_config: {
          code_sms: {
            enabled: true,
            instructions: '  The lockboxes are by the office door.  ',
          },
        },
      });

      expect(error).toBeUndefined();
      expect(value.door_lock_config).toEqual({
        code_sms: {
          enabled: true,
          instructions: 'The lockboxes are by the office door.',
        },
      });
    });

    it.each([
      ['off', { enabled: false }],
      ['on without instructions', { enabled: true, instructions: null }],
      ['on with blank instructions', { enabled: true, instructions: '' }],
      [
        'on with 500 characters of instructions',
        { enabled: true, instructions: 'x'.repeat(500) },
      ],
      ['null, to clear it', null],
    ])('accepts code_sms %s', (_case, codeSms) => {
      expect(
        validateUpdate({ door_lock_config: { code_sms: codeSms } }).error,
      ).toBeUndefined();
    });

    it.each([
      [
        'without enabled',
        { instructions: 'By the office' },
        'door_lock_config.code_sms.enabled is required',
      ],
      [
        "with enabled as the text 'true'",
        { enabled: 'true' },
        'door_lock_config.code_sms.enabled must be true or false',
      ],
      [
        'with enabled as 1',
        { enabled: 1 },
        'door_lock_config.code_sms.enabled must be true or false',
      ],
      [
        'with instructions that are not text',
        { enabled: true, instructions: 42 },
        'door_lock_config.code_sms.instructions must be a string',
      ],
      [
        'with instructions over 500 characters',
        { enabled: true, instructions: 'x'.repeat(501) },
        'door_lock_config.code_sms.instructions must be at most 500 characters',
      ],
      [
        'that is not an object',
        true,
        'door_lock_config.code_sms must be a JSON object',
      ],
    ])('rejects code_sms %s', (_case, codeSms, message) => {
      const { error } = validateUpdate({
        door_lock_config: { code_sms: codeSms },
      });

      expect(error?.message).toContain(message);
    });
  });

  describe('guest_verification', () => {
    it.each(['sms_code', 'caller_id', null])('accepts %s', (method) => {
      const { error, value } = validateUpdate({
        door_lock_config: {
          source_of_truth: 'daisy',
          guest_verification: method,
        },
      });

      expect(error).toBeUndefined();
      expect(value.door_lock_config.guest_verification).toBe(method);
    });

    it.each(['sms', 'SMS_CODE', 6, true])('rejects %p', (method) => {
      const { error } = validateUpdate({
        door_lock_config: { guest_verification: method },
      });

      expect(error?.message).toContain(
        'door_lock_config.guest_verification must be caller_id or sms_code',
      );
    });
  });
  describe('email_enabled', () => {
    it.each([true, false, null])('accepts %p', (enabled) => {
      const { error, value } = validateUpdate({
        door_lock_config: {
          source_of_truth: 'daisy',
          guest_verification: 'sms_code',
          email_enabled: enabled,
        },
      });

      expect(error).toBeUndefined();
      expect(value.door_lock_config.email_enabled).toBe(enabled);
    });

    it.each(['true', 1, 'yes'])('rejects %p', (enabled) => {
      const { error } = validateUpdate({
        door_lock_config: { email_enabled: enabled },
      });

      expect(error?.message).toContain(
        'door_lock_config.email_enabled must be true or false',
      );
    });
  });

  describe('text_session_types', () => {
    it.each([[['SMS']], [['SMS', 'CHAT', 'EMAIL']], [[]], [null]])(
      'accepts %p',
      (sessionTypes) => {
        const { error, value } = validateUpdate({
          door_lock_config: {
            source_of_truth: 'daisy',
            guest_verification: 'sms_code',
            text_session_types: sessionTypes,
          },
        });

        expect(error).toBeUndefined();
        expect(value.door_lock_config.text_session_types).toEqual(sessionTypes);
      },
    );

    it.each([
      ['a call, which always may', ['CALL']],
      ['a session the text agent never runs in', ['WEB']],
      ['a lowercase type', ['sms']],
      ['a string instead of a list', 'SMS'],
      ['true', true],
    ])('rejects %s', (_case, sessionTypes) => {
      const { error } = validateUpdate({
        door_lock_config: { text_session_types: sessionTypes },
      });

      expect(error?.message).toContain(
        'door_lock_config.text_session_types must be a list of SMS, CHAT, EMAIL',
      );
    });

    it('rejects a session type listed twice', () => {
      const { error } = validateUpdate({
        door_lock_config: { text_session_types: ['SMS', 'SMS'] },
      });

      expect(error?.message).toContain(
        'door_lock_config.text_session_types lists a session type more than once',
      );
    });
  });
  describe('parking_registration_url', () => {
    it.each([
      [
        ' https://www.1850boone.com/guest-parking ',
        'https://www.1850boone.com/guest-parking',
      ],
      [null, null],
    ])('accepts %p', (url, expected) => {
      const { error, value } = validateUpdate({
        door_lock_config: {
          source_of_truth: 'daisy',
          guest_verification: 'sms_code',
          parking_registration_url: url,
        },
      });

      expect(error).toBeUndefined();
      expect(value.door_lock_config.parking_registration_url).toBe(expected);
    });

    it.each([
      [
        'an http link',
        'http://www.1850boone.com/guest-parking',
        'must be an https link',
      ],
      [
        'text that is not a link',
        'see the front desk',
        'must be an https link',
      ],
      ['a blank value', ' ', 'cannot be blank'],
      ['a number', 12, 'must be a string'],
      [
        'a very long link',
        `https://example.com/${'a'.repeat(500)}`,
        'must be at most 500 characters',
      ],
    ])('rejects %s', (_case, url, message) => {
      const { error } = validateUpdate({
        door_lock_config: { parking_registration_url: url },
      });

      expect(error?.message).toContain(
        `door_lock_config.parking_registration_url ${message}`,
      );
    });
  });
});
