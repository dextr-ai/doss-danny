/* global describe, expect, it */
import { GuestVerificationPurpose } from '@/dtos/enum/GuestVerificationPurpose';
import {
  doorCodeEmailTemplate,
  guestVerificationEmailTemplate,
} from '@/services/messaging/messageTemplates';

describe('guestVerificationEmailTemplate', () => {
  it('mirrors the text: the purpose before the code, the expiry, and how to treat an email nobody asked for', () => {
    const email = guestVerificationEmailTemplate(
      'The 1850 Hotel',
      '482913',
      10,
    );

    expect(email.subject).toBe('The 1850 Hotel: your verification code');
    expect(email.textBody).toBe(
      [
        "The 1850 Hotel: someone contacting us asked for your room's door code.",
        "If that's you or someone in your party, give us this code in that conversation:\n482913",
        'It expires in 10 minutes.',
        "If not, ignore this email and don't share the code. Never give it to anyone who calls, texts or emails you asking for it.",
        'This is an automated message — please do not reply.',
      ].join('\n\n'),
    );
    expect(email.htmlBody).toContain('conversation:<br/>482913</p>');
  });

  it("says the code is for the stay's invoice when that is what was asked for", () => {
    const email = guestVerificationEmailTemplate(
      'The 1850 Hotel',
      '482913',
      10,
      GuestVerificationPurpose.INVOICE,
    );

    expect(email.textBody.split('\n\n')[0]).toBe(
      'The 1850 Hotel: someone contacting us asked for the invoice for your stay.',
    );
    expect(email.textBody).not.toContain('door code');
  });

  it('never puts the code in the subject, which the email service logs', () => {
    expect(
      guestVerificationEmailTemplate('Hotel 482913', '135790', 10).subject,
    ).not.toContain('135790');
  });

  it('escapes the hotel name in the HTML', () => {
    const email = guestVerificationEmailTemplate(
      'Bed & <Breakfast>',
      '482913',
      10,
    );

    expect(email.htmlBody).toContain('Bed &amp; &lt;Breakfast&gt;');
    expect(email.htmlBody).not.toContain('<Breakfast>');
    expect(email.textBody).toContain('Bed & <Breakfast>');
  });
});

describe('doorCodeEmailTemplate', () => {
  it('lists each room and code like the code text, then the instructions', () => {
    const email = doorCodeEmailTemplate(
      'The 1850 Hotel',
      [{ room: '202, 203', code: '5732' }],
      'Side door after 10 PM.',
    );

    expect(email.subject).toBe('The 1850 Hotel: your door code');
    expect(email.textBody).toBe(
      [
        'The 1850 Hotel: here is your door code.\nRoom 202, 203: door code 5732',
        'Side door after 10 PM.',
        "If you didn't ask for this, ignore this email. Never share the code with anyone who calls, texts or emails you asking for it.",
        'This is an automated message — please do not reply.',
        'Enjoy your stay!',
      ].join('\n\n'),
    );
    expect(email.subject).not.toContain('5732');
  });

  it('leaves out the room when none is assigned, and the instructions when there are none', () => {
    const email = doorCodeEmailTemplate(
      'The 1850 Hotel',
      [{ room: null, code: '5732' }],
      '',
    );

    expect(email.textBody).toMatch(
      /^The 1850 Hotel: here is your door code\.\nDoor code 5732\n\nIf you didn't ask/,
    );
  });
});
