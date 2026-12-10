import { summarizeReservationBody } from '@/cloudbeds/client/reservationLog';

describe('summarizeReservationBody', () => {
  it('keeps the reservation and its rooms, never the guests', () => {
    const logged = JSON.stringify(
      summarizeReservationBody({
        success: true,
        data: {
          reservationID: 'CB-1',
          status: 'confirmed',
          startDate: '2026-12-05',
          endDate: '2026-12-07',
          guestName: 'Jane Doe',
          guestEmail: 'jane@example.com',
          guestList: { g1: { guestPhone: '+15551234567' } },
          assigned: [
            {
              subReservationID: 'CB-1',
              roomTypeID: '111',
              roomID: 'r208',
              guestName: 'Jane Doe',
            },
          ],
        },
      }),
    );

    expect(logged).toContain('"reservationID":"CB-1"');
    expect(logged).toContain('"roomID":"r208"');
    expect(logged).not.toMatch(/Jane|jane@example\.com|5551234567/);
  });

  it('logs only the envelope when there is no reservation', () => {
    expect(
      summarizeReservationBody({ success: false, message: 'Invalid' }),
    ).toEqual({ success: false, message: 'Invalid' });
    expect(summarizeReservationBody('x')).toBe('[reservation not logged]');
  });
});
