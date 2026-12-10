/* global describe, expect, it */
import { installPgMemTestContextWithoutHotel } from '@/test/db/createPgMemTestContext';
import {
  STALE_FIXTURE_IDS,
  seedStaleReservationWithPayment,
} from '@/test/fixtures/staleReservationFixture';
import { createTestRoomReservationService } from '@/test/stubs/createTestRoomReservationService';
import { SessionType } from '../../../dtos/enum/SessionType';
import {
  expiredLinkEscalationMessage,
  guestPhoneNumbers,
} from '../paymentLinkExpiryNotificationService';

const SESSION_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

const EXPIRY_CONFIG = {
  enabled: true,
  recipient_email: 'ops@example.com',
  cc_emails: ['mgr@example.com'],
};

async function seedSession(
  knex: any,
  overrides: {
    metadata?: Record<string, unknown>;
    id?: string;
  } = {},
) {
  const id = overrides.id ?? SESSION_ID;
  const now = new Date();
  await knex('sessions').insert({
    id,
    caller_phone_number: '+15559876543',
    assistant_phone_number: STALE_FIXTURE_IDS.hotelId,
    session_status: 'COMPLETED',
    session_type: SessionType.CALL,
    hotel_id: STALE_FIXTURE_IDS.hotelId,
    metadata: JSON.stringify(overrides.metadata ?? {}),
    created_at: now,
    updated_at: now,
  });
  return id;
}

async function linkReservationToSession(knex: any, sessionId: string) {
  await knex('reservations')
    .where({ id: STALE_FIXTURE_IDS.reservationId })
    .update({ session_id: sessionId });
}

async function enableExpiryNotification(knex: any) {
  await knex('hotel_configurations')
    .where({ hotel_id: STALE_FIXTURE_IDS.hotelId })
    .update({
      payment_link_expiry_notification: JSON.stringify(EXPIRY_CONFIG),
    });
}

describe('PaymentLinkExpiryNotificationService', () => {
  const ctx = installPgMemTestContextWithoutHotel();

  it('sends email when payment link was sent, no forwarding, no escalation', async () => {
    const { service, mockEmailService } = createTestRoomReservationService({
      knex: ctx.knex,
    });

    await seedStaleReservationWithPayment(ctx.knex, { ageMinutes: 120 });
    await enableExpiryNotification(ctx.knex);
    const sessionId = await seedSession(ctx.knex, {
      metadata: { payment_link_sent: true, call_forwarded: false },
    });
    await linkReservationToSession(ctx.knex, sessionId);

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEmailService.sendTemplatedEmail).toHaveBeenCalledTimes(1);
    const callArgs = mockEmailService.sendTemplatedEmail.mock.calls[0][0];
    expect(callArgs.to).toBe('ops@example.com');
    expect(callArgs.cc).toEqual(['mgr@example.com']);
    expect(callArgs.templateName).toBe('generic-email');
    expect(callArgs.subject).toContain('Payment Link Expired');
    expect(callArgs.variables.detailRows).toMatchObject({
      Property: expect.any(String),
      'Guest Name': 'Test Guest',
      Phone: '+15559876543',
    });
  });

  it('skips when call_forwarded is true', async () => {
    const { service, mockEmailService } = createTestRoomReservationService({
      knex: ctx.knex,
    });

    await seedStaleReservationWithPayment(ctx.knex, { ageMinutes: 120 });
    await enableExpiryNotification(ctx.knex);
    const sessionId = await seedSession(ctx.knex, {
      metadata: { payment_link_sent: true, call_forwarded: true },
    });
    await linkReservationToSession(ctx.knex, sessionId);

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEmailService.sendTemplatedEmail).not.toHaveBeenCalled();
  });

  it('skips when escalation exists for session', async () => {
    const { service, mockEmailService } = createTestRoomReservationService({
      knex: ctx.knex,
    });

    await seedStaleReservationWithPayment(ctx.knex, { ageMinutes: 120 });
    await enableExpiryNotification(ctx.knex);
    const sessionId = await seedSession(ctx.knex, {
      metadata: { payment_link_sent: true, call_forwarded: false },
    });
    await linkReservationToSession(ctx.knex, sessionId);

    await ctx.knex('escalations').insert({
      phone_number: '+15559876543',
      message: 'Guest requested help',
      hotel_id: STALE_FIXTURE_IDS.hotelId,
      session_id: sessionId,
      status: 'OPEN',
      created_at: new Date(),
      updated_at: new Date(),
    });

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEmailService.sendTemplatedEmail).not.toHaveBeenCalled();
  });

  it('skips when payment_link_sent is false', async () => {
    const { service, mockEmailService } = createTestRoomReservationService({
      knex: ctx.knex,
    });

    await seedStaleReservationWithPayment(ctx.knex, { ageMinutes: 120 });
    await enableExpiryNotification(ctx.knex);
    const sessionId = await seedSession(ctx.knex, {
      metadata: { payment_link_sent: false, call_forwarded: false },
    });
    await linkReservationToSession(ctx.knex, sessionId);

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEmailService.sendTemplatedEmail).not.toHaveBeenCalled();
  });

  it('skips when config is not enabled for hotel', async () => {
    const { service, mockEmailService } = createTestRoomReservationService({
      knex: ctx.knex,
    });

    await seedStaleReservationWithPayment(ctx.knex, { ageMinutes: 120 });
    // Do NOT enable the config
    const sessionId = await seedSession(ctx.knex, {
      metadata: { payment_link_sent: true, call_forwarded: false },
    });
    await linkReservationToSession(ctx.knex, sessionId);

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEmailService.sendTemplatedEmail).not.toHaveBeenCalled();
  });

  it('skips when reservation has no session_id', async () => {
    const { service, mockEmailService } = createTestRoomReservationService({
      knex: ctx.knex,
    });

    await seedStaleReservationWithPayment(ctx.knex, { ageMinutes: 120 });
    await enableExpiryNotification(ctx.knex);
    // Don't link any session to the reservation

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEmailService.sendTemplatedEmail).not.toHaveBeenCalled();
  });

  it('logs error but does not block cancellation when email fails', async () => {
    const { service, mockEmailService } = createTestRoomReservationService({
      knex: ctx.knex,
    });
    mockEmailService.sendTemplatedEmail.mockRejectedValueOnce(
      new Error('SES failure'),
    );

    await seedStaleReservationWithPayment(ctx.knex, { ageMinutes: 120 });
    await enableExpiryNotification(ctx.knex);
    const sessionId = await seedSession(ctx.knex, {
      metadata: { payment_link_sent: true, call_forwarded: false },
    });
    await linkReservationToSession(ctx.knex, sessionId);

    const result = await service.cancelStaleReservationsAndPayments(60);

    // Cancellation should still succeed
    expect(result.reservations_updated).toBe(1);
    expect(mockEmailService.sendTemplatedEmail).toHaveBeenCalledTimes(1);
  });
});

const ESCALATION_CONFIG = { enabled: true, send_escalation: true };

async function enableExpiryEscalation(knex: any) {
  await knex('hotel_configurations')
    .where({ hotel_id: STALE_FIXTURE_IDS.hotelId })
    .update({
      payment_link_expiry_notification: JSON.stringify(ESCALATION_CONFIG),
    });
}

async function setSessionType(knex: any, sessionId: string, type: SessionType) {
  await knex('sessions')
    .where({ id: sessionId })
    .update({ session_type: type });
}

/** Another reservation shaped like the stale fixture's. */
async function insertReservation(
  knex: any,
  overrides: Record<string, unknown> & { id: string },
) {
  const base = await knex('reservations')
    .where({ id: STALE_FIXTURE_IDS.reservationId })
    .first();
  await knex('reservations').insert({ ...base, ...overrides });
}

describe('PaymentLinkExpiryNotificationService escalation', () => {
  const ctx = installPgMemTestContextWithoutHotel();

  async function seedExpiredLink(metadata: Record<string, unknown> = {}) {
    const bundle = createTestRoomReservationService({ knex: ctx.knex });
    await seedStaleReservationWithPayment(ctx.knex, { ageMinutes: 120 });
    await enableExpiryEscalation(ctx.knex);
    const sessionId = await seedSession(ctx.knex, { metadata });
    await linkReservationToSession(ctx.knex, sessionId);
    return { ...bundle, sessionId };
  }

  it('posts one escalation with the guest, hotel, room and dates, without needing the payment-link output', async () => {
    const { service, mockEmailService, mockEscalationService, sessionId } =
      await seedExpiredLink({ payment_link_sent: false });

    const result = await service.cancelStaleReservationsAndPayments(60);

    expect(result.reservations_updated).toBe(1);
    expect(mockEmailService.sendTemplatedEmail).not.toHaveBeenCalled();
    expect(mockEscalationService.handleEscalation).toHaveBeenCalledTimes(1);
    const [input, assistantPhone, sessionType] =
      mockEscalationService.handleEscalation.mock.calls[0];
    const hotel = await ctx
      .knex('hotels')
      .where({ id: STALE_FIXTURE_IDS.hotelId })
      .first();
    expect(assistantPhone).toBe(hotel.assistant_phone_number);
    expect(sessionType).toBe(SessionType.CALL);
    expect(input).toMatchObject({
      full_name: 'Test Guest',
      phone_number: '+15559876543',
      session_id: sessionId,
      status: 'OPEN',
    });
    expect(input.message).toBe(
      [
        "Payment link expired: the guest didn't complete their booking.",
        `Hotel: ${hotel.name}`,
        'Room: standard',
        'Dates: Mon, Jun 1, 2026 to Wed, Jun 3, 2026 (2 nights)',
        'Link sent by: phone call',
        'Please follow up with the guest.',
      ].join('\n'),
    );
  });

  it("uses the customer's phone when a web chat reservation holds the chat id", async () => {
    const { service, mockEscalationService, sessionId } =
      await seedExpiredLink();
    await setSessionType(ctx.knex, sessionId, SessionType.CHAT);
    await ctx
      .knex('reservations')
      .where({ id: STALE_FIXTURE_IDS.reservationId })
      .update({ phone_number: sessionId });

    await service.cancelStaleReservationsAndPayments(60);

    const [input, , sessionType] =
      mockEscalationService.handleEscalation.mock.calls[0];
    expect(sessionType).toBe(SessionType.CHAT);
    expect(input.phone_number).toBe('+15559876543');
    expect(input.message).toContain('Link sent by: web chat');
  });

  it('skips a guest who booked in the same conversation', async () => {
    const { service, mockEscalationService, sessionId } =
      await seedExpiredLink();
    await insertReservation(ctx.knex, {
      id: '66666666-6666-6666-6666-666666666666',
      booking_id: 'BKTEST002',
      session_id: sessionId,
      status: 'ACTIVE',
      phone_number: '+15550000000',
    });

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEscalationService.handleEscalation).not.toHaveBeenCalled();
  });

  it("still posts when the guest's other booking came before the link", async () => {
    const { service, mockEscalationService } = await seedExpiredLink();
    const linkCreatedAt = new Date(Date.now() - 120 * 60 * 1000);
    await insertReservation(ctx.knex, {
      id: '77777777-7777-7777-7777-777777777777',
      booking_id: 'BKEARLIER',
      session_id: null,
      status: 'ACTIVE',
      created_at: new Date(linkCreatedAt.getTime() - 60 * 60 * 1000),
    });

    await service.cancelStaleReservationsAndPayments(60);
    expect(mockEscalationService.handleEscalation).toHaveBeenCalledTimes(1);
  });

  it('skips a guest who booked after the link from the same phone', async () => {
    const { service, mockEscalationService } = await seedExpiredLink();
    await insertReservation(ctx.knex, {
      id: '88888888-8888-8888-8888-888888888888',
      booking_id: 'BKLATER',
      session_id: null,
      status: 'ACTIVE',
      created_at: new Date(),
    });

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEscalationService.handleEscalation).not.toHaveBeenCalled();
  });

  it('still posts when an earlier booking in the same conversation is active', async () => {
    const { service, mockEscalationService, sessionId } =
      await seedExpiredLink();
    const linkCreatedAt = new Date(Date.now() - 120 * 60 * 1000);
    await insertReservation(ctx.knex, {
      id: '99999999-9999-9999-9999-999999999999',
      booking_id: 'BKFIRSTSTAY',
      session_id: sessionId,
      status: 'ACTIVE',
      phone_number: '+15550000000',
      created_at: new Date(linkCreatedAt.getTime() - 30 * 60 * 1000),
    });

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEscalationService.handleEscalation).toHaveBeenCalledTimes(1);
  });

  it('skips a guest who booked after the link with the phone only on their profile', async () => {
    const { service, mockEscalationService } = await seedExpiredLink();
    await insertReservation(ctx.knex, {
      id: '12121212-1212-1212-1212-121212121212',
      booking_id: 'BKPROFILE',
      session_id: null,
      status: 'ACTIVE',
      phone_number: 'webchat-visitor-123',
      created_at: new Date(),
    });

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEscalationService.handleEscalation).not.toHaveBeenCalled();
  });

  it('posts once per conversation, for the newest link', async () => {
    const { service, mockEscalationService, sessionId } =
      await seedExpiredLink();
    await insertReservation(ctx.knex, {
      id: '99999999-9999-9999-9999-999999999999',
      booking_id: 'BKTEST003',
      session_id: sessionId,
      check_in: '2026-06-10',
      check_out: '2026-06-11',
      room_type: 'deluxe',
      created_at: new Date(Date.now() - 100 * 60 * 1000),
    });

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEscalationService.handleEscalation).toHaveBeenCalledTimes(1);
    const [input] = mockEscalationService.handleEscalation.mock.calls[0];
    expect(input.message).toContain('Room: deluxe');
    expect(input.message).toContain('Wed, Jun 10, 2026 to Thu, Jun 11, 2026');
  });

  it('waits while a newer link from the conversation is still open', async () => {
    const { service, mockEscalationService, sessionId } =
      await seedExpiredLink();
    await insertReservation(ctx.knex, {
      id: 'bbbbbbbb-0000-0000-0000-000000000001',
      booking_id: 'BKNEWER',
      session_id: sessionId,
      created_at: new Date(Date.now() - 10 * 60 * 1000),
    });

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEscalationService.handleEscalation).not.toHaveBeenCalled();
  });

  it('lists every room of a multi-room booking', async () => {
    const { service, mockEscalationService, sessionId } =
      await seedExpiredLink();
    await ctx
      .knex('reservations')
      .where({ id: STALE_FIXTURE_IDS.reservationId })
      .update({ booking_id: 'BKMULTI_1' });
    await insertReservation(ctx.knex, {
      id: 'aaaaaaaa-0000-0000-0000-000000000001',
      booking_id: 'BKMULTI_2',
      session_id: sessionId,
      room_type: 'deluxe',
    });

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEscalationService.handleEscalation).toHaveBeenCalledTimes(1);
    const [input] = mockEscalationService.handleEscalation.mock.calls[0];
    expect(input.message).toMatch(/Room: (standard, deluxe|deluxe, standard)/);
  });

  it('skips when staff already have an escalation for the conversation', async () => {
    const { service, mockEscalationService, sessionId } =
      await seedExpiredLink();
    await ctx.knex('escalations').insert({
      phone_number: '+15559876543',
      message: 'Guest asked for a callback',
      hotel_id: STALE_FIXTURE_IDS.hotelId,
      session_id: sessionId,
      status: 'OPEN',
      created_at: new Date(),
      updated_at: new Date(),
    });

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEscalationService.handleEscalation).not.toHaveBeenCalled();
  });

  it('skips when the call was transferred to staff', async () => {
    const { service, mockEscalationService } = await seedExpiredLink({
      call_forwarded: true,
    });

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEscalationService.handleEscalation).not.toHaveBeenCalled();
  });

  it('still cancels when posting the escalation fails', async () => {
    const { service, mockEscalationService } = await seedExpiredLink();
    mockEscalationService.handleEscalation.mockRejectedValueOnce(
      new Error('Slack down'),
    );

    const result = await service.cancelStaleReservationsAndPayments(60);

    expect(result.reservations_updated).toBe(1);
    expect(mockEscalationService.handleEscalation).toHaveBeenCalledTimes(1);
  });

  it('emails every room when both are on, although the first room escalated', async () => {
    const { service, mockEmailService, mockEscalationService, sessionId } =
      await seedExpiredLink({ payment_link_sent: true });
    await ctx
      .knex('hotel_configurations')
      .where({ hotel_id: STALE_FIXTURE_IDS.hotelId })
      .update({
        payment_link_expiry_notification: JSON.stringify({
          ...EXPIRY_CONFIG,
          send_escalation: true,
        }),
      });
    await insertReservation(ctx.knex, {
      id: 'aaaaaaaa-0000-0000-0000-000000000002',
      booking_id: `${STALE_FIXTURE_IDS.reservationId.slice(0, 4)}_2`,
      session_id: sessionId,
      room_type: 'deluxe',
    });
    // Like the real handleEscalation, the alert saves an escalation for the conversation.
    mockEscalationService.handleEscalation.mockImplementation(async () => {
      await ctx.knex('escalations').insert({
        phone_number: '+15559876543',
        message: 'Payment link expired',
        hotel_id: STALE_FIXTURE_IDS.hotelId,
        session_id: sessionId,
        status: 'OPEN',
        created_at: new Date(),
        updated_at: new Date(),
      });
    });

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEscalationService.handleEscalation).toHaveBeenCalledTimes(1);
    expect(mockEmailService.sendTemplatedEmail).toHaveBeenCalledTimes(2);
  });

  it('sends both the email and the escalation when both are on', async () => {
    const { service, mockEmailService, mockEscalationService } =
      await seedExpiredLink({ payment_link_sent: true });
    await ctx
      .knex('hotel_configurations')
      .where({ hotel_id: STALE_FIXTURE_IDS.hotelId })
      .update({
        payment_link_expiry_notification: JSON.stringify({
          ...EXPIRY_CONFIG,
          send_escalation: true,
        }),
      });

    await service.cancelStaleReservationsAndPayments(60);

    expect(mockEmailService.sendTemplatedEmail).toHaveBeenCalledTimes(1);
    expect(mockEscalationService.handleEscalation).toHaveBeenCalledTimes(1);
  });
});

describe('guestPhoneNumbers', () => {
  it('keeps phone-like values once and drops ids and blanks', () => {
    expect(
      guestPhoneNumbers(
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        ' +1 (555) 987-6543 ',
        '+1 (555) 987-6543',
        '',
        null,
        undefined,
        '12345',
      ),
    ).toEqual(['+1 (555) 987-6543']);
  });
});

describe('expiredLinkEscalationMessage', () => {
  it('says 1 night and leaves out an unknown channel', () => {
    expect(
      expiredLinkEscalationMessage({
        hotelName: 'The Haven Hotel',
        roomTypes: ['King', 'King', ''],
        checkIn: '2026-12-20',
        checkOut: '2026-12-21',
        sessionType: 'EXTERNAL',
      }),
    ).toBe(
      [
        "Payment link expired: the guest didn't complete their booking.",
        'Hotel: The Haven Hotel',
        'Room: King',
        'Dates: Sun, Dec 20, 2026 to Mon, Dec 21, 2026 (1 night)',
        'Please follow up with the guest.',
      ].join('\n'),
    );
  });
});
