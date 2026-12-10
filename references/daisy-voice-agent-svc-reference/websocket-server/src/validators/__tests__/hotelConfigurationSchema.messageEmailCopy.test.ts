/* global describe, expect, it */
import { hotelConfigurationSchema } from '@/validators/hotelConfigurationSchema';

function validate(messageEmailCopy: unknown) {
  return hotelConfigurationSchema.validate(
    { message_email_copy: messageEmailCopy },
    { context: { isUpdate: true }, abortEarly: false, stripUnknown: true },
  );
}

describe('message_email_copy', () => {
  it('accepts a recipient, with or without CCs', () => {
    expect(
      validate({ enabled: true, recipient_email: 'info@example.com' }).error,
    ).toBe(undefined);
    expect(
      validate({
        enabled: true,
        recipient_email: 'info@example.com',
        cc_emails: ['manager@example.com'],
      }).value.message_email_copy,
    ).toEqual({
      enabled: true,
      recipient_email: 'info@example.com',
      cc_emails: ['manager@example.com'],
    });
  });

  it('allows clearing it', () => {
    expect(validate(null).error).toBe(undefined);
  });

  it('needs a valid recipient and a boolean switch', () => {
    expect(validate({ enabled: true }).error?.message).toBe(
      'message_email_copy.recipient_email is required',
    );
    expect(
      validate({ enabled: true, recipient_email: 'not-an-email' }).error
        ?.message,
    ).toBe('message_email_copy.recipient_email must be a valid email');
    expect(
      validate({ enabled: 'yes', recipient_email: 'info@example.com' }).error
        ?.message,
    ).toBe('message_email_copy.enabled must be a boolean');
    expect(
      validate({
        enabled: true,
        recipient_email: 'info@example.com',
        cc_emails: ['nope'],
      }).error,
    ).toBeDefined();
  });
});
