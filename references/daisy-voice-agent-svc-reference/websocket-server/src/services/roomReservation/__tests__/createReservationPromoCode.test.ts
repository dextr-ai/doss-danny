/* global beforeEach, describe, expect, it */
import { SessionType } from '@/dtos/enum/SessionType';
import { PMSQuote } from '@/pms/types/Quote';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';
import { createTestRoomReservationService } from '@/test/stubs/createTestRoomReservationService';
import { StubPmsReservationService } from '@/test/stubs/StubPmsReservationService';
import { RoomReservationService } from '../roomReservationService';

const quote: PMSQuote = {
  amountCharged: 0,
  base_rate: 143.1,
  fees: 0,
  taxes: 21.47,
  total_amount: 164.57,
};

const GUEST = {
  check_in: '2099-01-07',
  check_out: '2099-01-09',
  customer_first_name: 'Test',
  customer_last_name: 'Guest',
  customer_phone_number: '+15559876543',
  session_type: SessionType.SMS,
};

describe('promo_code on reservation requests', () => {
  const ctx = installPgMemTestContext();
  let service: RoomReservationService;
  let pms: StubPmsReservationService;

  beforeEach(() => {
    pms = new StubPmsReservationService();
    service = createTestRoomReservationService({
      externalStubs: { pmsReservationService: pms },
      knex: ctx.knex,
    }).service;
  });

  const createSingle = (extra: Record<string, unknown>) =>
    service.createSingleRoomReservation(
      { ...GUEST, num_adults: 2, room_id: 101, ...extra } as any,
      '+15559876543',
      RESERVATION_FLOW_FIXTURE_IDS.assistantPhoneNumber,
      '77777777-7777-7777-7777-777777777777',
      SessionType.SMS,
    );

  it('passes the guest promo code to the PMS quote for a single room', async () => {
    pms.getQuote.mockResolvedValueOnce(quote);

    await createSingle({ promo_code: 'APP10' });

    expect(pms.getQuote).toHaveBeenCalledWith(
      expect.objectContaining({ promo_code: 'APP10' }),
    );
  });

  it('sends no promo code when the guest gave none', async () => {
    pms.getQuote.mockResolvedValueOnce(quote);

    await createSingle({});

    expect(pms.getQuote.mock.calls[0][0]).not.toHaveProperty('promo_code');
  });

  it('passes it to every room quote of a multi-room booking', async () => {
    pms.getQuote.mockResolvedValue(quote);

    await service.createMultiRoomReservation(
      {
        ...GUEST,
        people_per_room: {
          '101': [{ num_adults: 2, num_children: 0 }],
          '102': [{ num_adults: 1, num_children: 0 }],
        },
        room_ids: [101, 102],
        promo_code: 'APP10',
      } as any,
      '+15559876543',
      RESERVATION_FLOW_FIXTURE_IDS.assistantPhoneNumber,
      '77777777-7777-7777-7777-777777777777',
      SessionType.SMS,
    );

    expect(pms.getQuote).toHaveBeenCalledTimes(2);
    for (const [request] of pms.getQuote.mock.calls) {
      expect(request).toEqual(expect.objectContaining({ promo_code: 'APP10' }));
    }
  });
});
