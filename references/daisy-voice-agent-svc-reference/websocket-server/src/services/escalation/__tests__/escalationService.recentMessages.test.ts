/* global afterEach, beforeEach, describe, expect, it, jest */
import { EscalationStatus } from '@/dtos/enum/EscalationStatus';
import { EscalationRepository } from '@/repositories/EscalationRepository';
import {
  EscalationService,
  RECENT_MESSAGE_SUMMARY_MAX,
} from '@/services/escalation/escalationService';
import { HotelService } from '@/services/hotel/hotelService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { SMSNotificationService } from '@/services/notification/smsNotificationService';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';
import { randomUUID } from 'node:crypto';

jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

const HOTEL_ID = RESERVATION_FLOW_FIXTURE_IDS.hotelId;
const OTHER_HOTEL_ID = '33333333-3333-4333-8333-333333333333';
/** The caller number as validatePhoneNumber stores it: digits only. */
const CALLER = '18285550123';
const OTHER_CALLER = '18285559999';
const CURRENT_SESSION = '44444444-4444-4444-8444-444444444444';
/** Tue Nov 10, 9 AM in the fixture hotel's timezone (America/New_York). */
const NOW = new Date('2026-11-10T14:00:00Z');

describe('EscalationService.getRecentMessagesForCaller', () => {
  const ctx = installPgMemTestContext();
  let service: EscalationService;
  let getHotelById: jest.Mock;

  beforeEach(() => {
    // Only the clock: knex and pg-mem still need real timers.
    jest.useFakeTimers({
      now: NOW,
      doNotFake: [
        'nextTick',
        'setImmediate',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'queueMicrotask',
      ],
    });
    getHotelById = jest
      .fn()
      .mockResolvedValue({ id: HOTEL_ID, timezone: 'America/New_York' });
    service = new EscalationService(
      new EscalationRepository(ctx.knex),
      { getHotelById } as unknown as HotelService,
      { getChatService: jest.fn() },
      {} as SMSNotificationService,
      {} as HotelConfigurationService,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function leave(
    message: string,
    createdAt: string,
    overrides: Record<string, unknown> = {},
  ) {
    await ctx.knex('escalations').insert({
      id: randomUUID(),
      hotel_id: HOTEL_ID,
      phone_number: CALLER,
      full_name: 'Ada Lovelace',
      message,
      status: EscalationStatus.OPEN,
      session_id: randomUUID(),
      created_at: new Date(createdAt),
      updated_at: new Date(createdAt),
      ...overrides,
    });
  }

  it("returns the caller's messages, newest first, in the hotel's time", async () => {
    await leave('Wants a refund for the deposit', '2026-11-09T20:12:00Z');
    await leave('Asked about parking', '2026-11-10T13:30:00Z', {
      status: EscalationStatus.DONE,
    });

    await expect(
      service.getRecentMessagesForCaller(HOTEL_ID, CALLER, CURRENT_SESSION),
    ).resolves.toEqual({
      has_recent_messages: true,
      messages: [
        {
          created_at_local: 'Nov 10, 8:30 AM',
          days_ago: 0,
          summary: 'Asked about parking',
          status: EscalationStatus.DONE,
        },
        {
          created_at_local: 'Nov 9, 3:12 PM',
          days_ago: 1,
          summary: 'Wants a refund for the deposit',
          status: EscalationStatus.OPEN,
        },
      ],
    });
    expect(getHotelById).toHaveBeenCalledWith(HOTEL_ID);
  });

  it("never returns another caller's or another hotel's messages", async () => {
    await leave('Someone else', '2026-11-09T20:12:00Z', {
      phone_number: OTHER_CALLER,
    });
    await leave('Other hotel', '2026-11-09T20:12:00Z', {
      hotel_id: OTHER_HOTEL_ID,
    });

    await expect(
      service.getRecentMessagesForCaller(HOTEL_ID, CALLER, CURRENT_SESSION),
    ).resolves.toEqual({ has_recent_messages: false });
    expect(getHotelById).not.toHaveBeenCalled();
  });

  it('matches a number stored with a + or formatting', async () => {
    await leave('Formatted', '2026-11-09T20:12:00Z', {
      phone_number: '+1 (828) 555-0123',
    });

    const result = await service.getRecentMessagesForCaller(
      HOTEL_ID,
      CALLER,
      CURRENT_SESSION,
    );

    expect(result.has_recent_messages).toBe(true);
  });

  it('leaves out messages older than 7 days and those from this call', async () => {
    await leave('Too old', '2026-11-03T13:59:00Z');
    await leave('From this call', '2026-11-10T13:55:00Z', {
      session_id: CURRENT_SESSION,
    });
    await leave('No session', '2026-11-04T15:00:00Z', { session_id: null });

    await expect(
      service.getRecentMessagesForCaller(HOTEL_ID, CALLER, CURRENT_SESSION),
    ).resolves.toEqual({
      has_recent_messages: true,
      messages: [expect.objectContaining({ summary: 'No session' })],
    });
  });

  it('returns at most the 3 newest', async () => {
    for (const day of [5, 6, 7, 8, 9]) {
      await leave(`Day ${day}`, `2026-11-0${day}T15:00:00Z`);
    }

    const result = await service.getRecentMessagesForCaller(
      HOTEL_ID,
      CALLER,
      CURRENT_SESSION,
    );

    expect(
      result.has_recent_messages && result.messages.map((m) => m.summary),
    ).toEqual(['Day 9', 'Day 8', 'Day 7']);
  });

  it('counts days in the hotel timezone, across the end of daylight saving', async () => {
    // Sat Oct 31, 11 PM in New York is already Nov 1 in UTC; clocks went back on Nov 1.
    jest.setSystemTime(new Date('2026-11-03T14:00:00Z'));
    await leave('Late Saturday', '2026-11-01T03:00:00Z');

    const result = await service.getRecentMessagesForCaller(
      HOTEL_ID,
      CALLER,
      CURRENT_SESSION,
    );

    expect(result).toEqual({
      has_recent_messages: true,
      messages: [
        expect.objectContaining({
          created_at_local: 'Oct 31, 11:00 PM',
          days_ago: 3,
        }),
      ],
    });
  });

  it(`cuts each message to ${RECENT_MESSAGE_SUMMARY_MAX} characters on one line`, async () => {
    await leave(
      `Refund request:\n${'details '.repeat(60)}`,
      '2026-11-09T20:12:00Z',
    );

    const result = await service.getRecentMessagesForCaller(
      HOTEL_ID,
      CALLER,
      CURRENT_SESSION,
    );

    const summary = result.has_recent_messages
      ? result.messages[0].summary
      : '';
    expect(summary.length).toBeLessThanOrEqual(RECENT_MESSAGE_SUMMARY_MAX);
    expect(summary).toMatch(/^Refund request: details details .*details…$/);
  });

  it('reads nothing for a caller number without digits', async () => {
    await expect(
      service.getRecentMessagesForCaller(HOTEL_ID, '', CURRENT_SESSION),
    ).resolves.toEqual({ has_recent_messages: false });
  });
});
