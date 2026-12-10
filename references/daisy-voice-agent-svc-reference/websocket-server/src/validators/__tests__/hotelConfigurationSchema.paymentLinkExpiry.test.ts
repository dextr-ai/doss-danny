/* global describe, expect, it */
import { hotelConfigurationSchema } from '@/validators/hotelConfigurationSchema';

function validate(paymentLinkExpiry: unknown) {
  return hotelConfigurationSchema.validate(
    { payment_link_expiry_notification: paymentLinkExpiry },
    { context: { isUpdate: true }, abortEarly: false, stripUnknown: true },
  );
}

describe('payment_link_expiry_notification', () => {
  it('accepts the escalation alone, the email alone, or both', () => {
    expect(validate({ enabled: true, send_escalation: true }).error).toBe(
      undefined,
    );
    expect(
      validate({ enabled: true, recipient_email: 'ops@example.com' }).error,
    ).toBe(undefined);
    expect(
      validate({
        enabled: true,
        recipient_email: 'ops@example.com',
        cc_emails: ['gm@example.com'],
        send_escalation: true,
      }).value.payment_link_expiry_notification,
    ).toEqual({
      enabled: true,
      recipient_email: 'ops@example.com',
      cc_emails: ['gm@example.com'],
      send_escalation: true,
    });
  });

  it('refuses turning it on with nowhere to send it', () => {
    expect(validate({ enabled: true }).error?.message).toBe(
      'payment_link_expiry_notification needs recipient_email or send_escalation when enabled',
    );
    expect(
      validate({ enabled: true, send_escalation: false }).error?.message,
    ).toContain('needs recipient_email or send_escalation');
  });

  it('allows turning it off or clearing it', () => {
    expect(validate({ enabled: false }).error).toBe(undefined);
    expect(validate(null).error).toBe(undefined);
  });

  it('rejects a bad email or a non-boolean switch', () => {
    expect(
      validate({ enabled: true, recipient_email: 'not-an-email' }).error
        ?.message,
    ).toContain('recipient_email must be a valid email');
    expect(
      validate({ enabled: true, send_escalation: 'yes' }).error?.message,
    ).toContain('send_escalation must be a boolean');
  });
});
