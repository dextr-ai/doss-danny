/* global describe, expect, it */
import {
  maskDigits,
  maskEmail,
  maskEmailAddresses,
  maskName,
  maskPhone,
} from '@/utils/maskContact';

describe('maskContact', () => {
  it.each([
    ['laura@laura2.com', 'l•••@laura2.com'],
    [' Ada.Lovelace@Example.co.uk ', 'A•••@Example.co.uk'],
    ['x@guest.booking.com', 'x•••@guest.booking.com'],
    ['not-an-email', '•••'],
    ['@nouser.com', '•••'],
  ])('masks the email %p as %p', (email, masked) => {
    expect(maskEmail(email)).toBe(masked);
  });

  it.each([
    ['+18285551234', '•••1234'],
    ['(828) 555-1234', '•••1234'],
    ['+44 7700 900123', '•••0123'],
    ['12', '•••'],
  ])('masks the phone %p as %p', (phone, masked) => {
    expect(maskPhone(phone)).toBe(masked);
  });

  it('masks every address in a text, and leaves the rest', () => {
    expect(
      maskEmailAddresses(
        'Email address is not verified. The following identities failed the check in region US-WEST-1: noreply@dev.dextr.ai, laura@laura2.com',
      ),
    ).toBe(
      'Email address is not verified. The following identities failed the check in region US-WEST-1: n•••@dev.dextr.ai, l•••@laura2.com',
    );
    expect(maskEmailAddresses('<laura@laura2.com>')).toBe('<l•••@laura2.com>');
    expect(maskEmailAddresses('no address here')).toBe('no address here');
  });

  it('masks every run of 4 or more digits in a text, and leaves the rest', () => {
    expect(
      maskDigits(
        "Failed to send SMS/MMS: The 'To' number +15552223333 is not a valid phone number (21211).",
      ),
    ).toBe(
      "Failed to send SMS/MMS: The 'To' number +[digits] is not a valid phone number ([digits]).",
    );
    expect(maskDigits('Twilio 500')).toBe('Twilio 500');
  });

  it('masks a name to its first letter and length', () => {
    expect(maskName('Ambalia')).toBe('A7');
    expect(maskName('García')).toBe('G6');
    expect(maskName('')).toBe('');
  });
});
