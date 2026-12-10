/* global describe, expect, it */
import { SessionType } from '@/dtos/enum/SessionType';
import { messageEmailCopy } from '@/services/escalation/messageEmailCopy';

const HOTEL = { name: 'Waves Motel', timezone: 'Pacific/Auckland' };
const CONFIG = { enabled: true, recipient_email: 'info@example.com' };
const MESSAGE = {
  message: 'TV not working in room 7; asks for a late check-out tomorrow.',
  full_name: 'Jo Lee',
  phone_number: '+64211234567',
};
// Saturday 5 Dec 2026, 9:12 PM in Auckland (NZDT, UTC+13).
const NOW = new Date('2026-12-05T08:12:00Z');

describe('messageEmailCopy', () => {
  it('is off unless the hotel turned it on with a recipient', () => {
    expect(
      messageEmailCopy(HOTEL, null, MESSAGE, SessionType.CALL, NOW),
    ).toBeNull();
    expect(
      messageEmailCopy(
        HOTEL,
        { ...CONFIG, enabled: false },
        MESSAGE,
        SessionType.CALL,
        NOW,
      ),
    ).toBeNull();
    expect(
      messageEmailCopy(
        HOTEL,
        { enabled: true, recipient_email: '' },
        MESSAGE,
        SessionType.CALL,
        NOW,
      ),
    ).toBeNull();
  });

  it('never copies a message from an email conversation', () => {
    expect(
      messageEmailCopy(HOTEL, CONFIG, MESSAGE, SessionType.EMAIL, NOW),
    ).toBeNull();
  });

  it('builds the copy with the guest details in the hotel timezone', () => {
    const email = messageEmailCopy(
      HOTEL,
      { ...CONFIG, cc_emails: ['manager@example.com'] },
      MESSAGE,
      SessionType.CALL,
      NOW,
    );

    expect(email).toMatchObject({
      to: 'info@example.com',
      cc: ['manager@example.com'],
      templateName: 'generic-email',
      subject: 'New guest message for Waves Motel: Jo Lee',
    });
    expect(email?.variables?.detailRows).toEqual({
      'Guest Name': 'Jo Lee',
      Phone: '+64211234567',
      Received: 'Sat 5 Dec 2026, 9:12 PM',
      Channel: 'Phone call',
      Message: MESSAGE.message,
    });
  });

  it('copes with missing details and an unknown timezone', () => {
    const email = messageEmailCopy(
      { name: 'Waves Motel', timezone: 'Not/AZone' },
      { ...CONFIG, cc_emails: [] },
      { message: 'Call me back', full_name: ' ', phone_number: '' },
      undefined,
      NOW,
    );

    expect(email?.cc).toBeUndefined();
    expect(email?.subject).toBe('New guest message for Waves Motel: Guest');
    expect(email?.variables?.detailRows).toEqual({
      'Guest Name': 'Guest',
      Phone: 'Not given',
      Received: 'Sat 5 Dec 2026, 8:12 AM UTC',
      Message: 'Call me back',
    });
  });
});
