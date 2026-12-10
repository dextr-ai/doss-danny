import { multiRoomReservationCancelledByDashboardSMSTemplate } from '@/services/messaging/messageTemplates';
import { Country } from '@/types/enums';

describe('multiRoomReservationCancelledByDashboardSMSTemplate', () => {
  const rooms = [
    {
      booking_id: 'BK97531_1',
      room_type: 'Deluxe King',
      check_in: new Date(2026, 10, 20),
      check_out: new Date(2026, 10, 22),
    },
    {
      booking_id: 'BK97531_2',
      room_type: 'Queen Suite',
      check_in: new Date(2026, 10, 20),
      check_out: new Date(2026, 10, 22),
    },
  ];

  it('lists every cancelled room once, under the shared booking ID', () => {
    const sms = multiRoomReservationCancelledByDashboardSMSTemplate(
      'Ava',
      'Prospector Hotel',
      '+15551234567',
      Country.US,
      rooms,
    );

    expect(sms).toContain('Hi Ava, this is Prospector Hotel.');
    expect(sms).toContain(
      'Your reservation (booking ID BK97531) has been cancelled. These 2 rooms were cancelled:',
    );
    expect(sms).toContain('- Deluxe King, 2026-11-20 to 2026-11-22');
    expect(sms).toContain('- Queen Suite, 2026-11-20 to 2026-11-22');
    expect(sms).not.toContain('BK97531_1');
    expect(sms).toContain('automated message');
  });

  it('drops the automated-message note when the SMS agent is on', () => {
    const sms = multiRoomReservationCancelledByDashboardSMSTemplate(
      'Ava',
      'Prospector Hotel',
      '+15551234567',
      Country.US,
      rooms,
      true,
    );

    expect(sms).not.toContain('automated message');
  });
});
