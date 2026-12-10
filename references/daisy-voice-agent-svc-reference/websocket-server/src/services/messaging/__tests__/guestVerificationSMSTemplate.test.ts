/* global describe, expect, it */
import { GuestVerificationPurpose } from '@/dtos/enum/GuestVerificationPurpose';
import { guestVerificationSMSTemplate } from '@/services/messaging/messageTemplates';

describe('guestVerificationSMSTemplate', () => {
  it('says what the code is for before the digits, and how to treat a text nobody asked for', () => {
    expect(
      guestVerificationSMSTemplate('The 1850 Hotel', '482913', 10, true),
    ).toBe(
      "The 1850 Hotel: someone contacting us asked for your room's door code. If that's you or someone in your party, give us this code in that conversation: 482913. If not, ignore this text and don't share the code. Never give it to anyone who calls or texts you asking for it. It expires in 10 minutes.",
    );
  });

  it("says the code is for the stay's invoice when that is what was asked for", () => {
    const text = guestVerificationSMSTemplate(
      'The 1850 Hotel',
      '482913',
      10,
      true,
      GuestVerificationPurpose.INVOICE,
    );

    expect(text).toMatch(
      /^The 1850 Hotel: someone contacting us asked for the invoice for your stay\. If that's you or someone in your party, give us this code in that conversation: 482913\. /,
    );
    expect(text).not.toContain('door code');
  });

  it('says the code is about a change to the reservation for a verify check', () => {
    const text = guestVerificationSMSTemplate(
      'The 1850 Hotel',
      '482913',
      10,
      true,
      GuestVerificationPurpose.VERIFY,
    );

    expect(text).toContain('asked for a change to your reservation.');
    expect(text).not.toContain('door code');
  });

  it('asks guests not to reply when no texting agent answers the number', () => {
    expect(
      guestVerificationSMSTemplate('The 1850 Hotel', '482913', 10),
    ).toMatch(
      /expires in 10 minutes\.\nPlease note: this is an automated message — please do not reply\.$/,
    );
  });
});
