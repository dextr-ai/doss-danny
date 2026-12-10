/* global beforeEach, describe, expect, it, jest */
import type { Response } from 'express';
import { HotelConfiguration } from '../../models/HotelConfiguration';
import { UserRole } from '../../models/User';
import { HotelConfigurationRepository } from '../../repositories/HotelConfigurationRepository';
import { HotelRepository } from '../../repositories/HotelRepository';
import { HotelService } from '../../services/hotel/hotelService';
import { HotelConfigurationService } from '../../services/hotelConfiguration/hotelConfigurationService';
import { VapiAssistantService } from '../../services/vapi/vapiAssistantService';
import { installPgMemTestContext } from '../../test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '../../test/fixtures/reservationFlowFixture';
import { AuthenticatedRequest } from '../../types/customRequest';
import { HotelController } from '../hotelController';

const DAY_RULE = {
  priority: 10,
  phone_number: '+15555550101',
  label: 'Joel',
  conditions: { specific_dates: ['2026-11-04'] },
  enabled: true,
};
const TRANSFERS = {
  enabled: true,
  default_phone_number: '+15555550103',
  rules: [DAY_RULE],
};
const ALERT = {
  enabled: true,
  message:
    'This is Danny for {hotel_name}. A guest reported: {summary}. Goodbye.',
};

const SAME_DAY_ALERT = {
  enabled: true,
  message:
    'Same-day booking at {hotel_name} for {guest_name}, {room_type}. Goodbye.',
  time_range: { start: '12:00', end: '17:00' },
};

const URGENT_ALERT = {
  enabled: true,
  other_area_hotel_id: '22222222-2222-4222-8222-222222222222',
  manager_attempts: 2,
  backup_contacts: [
    { name: 'Heather Hunter', phone_number: '+15555550104' },
    { name: 'Nate Winkler', phone_number: '+15555550105' },
  ],
};

type TestResponse = Response & {
  statusCode?: number;
  body?: {
    success: boolean;
    data?: HotelConfiguration | null;
    details?: string[];
  };
};

function createResponse(): TestResponse {
  const res = {} as TestResponse;
  res.status = ((code: number) => {
    res.statusCode = code;
    return res;
  }) as Response['status'];
  res.json = ((payload: TestResponse['body']) => {
    res.body = payload;
    return res;
  }) as Response['json'];
  return res;
}

describe('HotelController call_forwarding_configuration (pg-mem)', () => {
  const ctx = installPgMemTestContext();
  const hotelId = RESERVATION_FLOW_FIXTURE_IDS.hotelId;
  let controller: HotelController;
  let hotelConfigurationRepository: HotelConfigurationRepository;

  beforeEach(() => {
    const hotelRepository = new HotelRepository(ctx.knex);
    hotelConfigurationRepository = new HotelConfigurationRepository(ctx.knex);
    const vapiAssistantService = {
      syncStructuredOutputs: jest.fn().mockResolvedValue(undefined),
    } as unknown as VapiAssistantService;
    controller = new HotelController(
      new HotelService(hotelRepository, hotelConfigurationRepository),
      new HotelConfigurationService(
        hotelConfigurationRepository,
        hotelRepository,
        vapiAssistantService,
      ),
    );
  });

  async function putCallForwarding(callForwarding: unknown) {
    const res = createResponse();
    await controller.updateHotelConfiguration(
      {
        params: { id: hotelId },
        body: { call_forwarding_configuration: callForwarding },
        user: { id: 'user-1', username: 'admin', role: UserRole.SUPERADMIN },
      } as unknown as AuthenticatedRequest,
      res,
    );
    return res;
  }

  /** The stored config; rule ids are left out, since Daisy assigns them on every PUT. */
  async function stored() {
    const config = (await hotelConfigurationRepository.findByHotelId(hotelId))
      ?.call_forwarding_configuration;
    if (!config?.rules) return config;
    return {
      ...config,
      rules: config.rules.map(({ id: _id, ...rule }) => rule),
    };
  }

  it('turns the emergency phone alert on without dropping the transfer rules', async () => {
    expect((await putCallForwarding(TRANSFERS)).statusCode).toBe(200);

    expect(
      (await putCallForwarding({ emergency_phone_alert: ALERT })).statusCode,
    ).toBe(200);

    await expect(stored()).resolves.toEqual({
      ...TRANSFERS,
      emergency_phone_alert: ALERT,
    });
  });

  it('keeps the emergency phone alert when the transfer rules are replaced', async () => {
    await putCallForwarding({ ...TRANSFERS, emergency_phone_alert: ALERT });
    const nextDay = {
      ...DAY_RULE,
      phone_number: '+15555550102',
      conditions: { specific_dates: ['2026-11-05'] },
    };

    await putCallForwarding({ ...TRANSFERS, rules: [nextDay] });

    await expect(stored()).resolves.toEqual({
      ...TRANSFERS,
      rules: [nextDay],
      emergency_phone_alert: ALERT,
    });
  });

  it('turns just the alert off, or clears the whole configuration', async () => {
    await putCallForwarding({ ...TRANSFERS, emergency_phone_alert: ALERT });

    await putCallForwarding({ emergency_phone_alert: null });
    await expect(stored()).resolves.toEqual({
      ...TRANSFERS,
      emergency_phone_alert: null,
    });

    await putCallForwarding(null);
    await expect(stored()).resolves.toBeNull();
  });

  it.each([
    [
      'a message without {summary}',
      { enabled: true, message: 'Emergency at {hotel_name}.' },
      'must contain {summary}',
    ],
    [
      'a phone number as phone_number_id',
      { enabled: true, phone_number_id: '+18285550100' },
      'VAPI Phone Number id',
    ],
    ['enabled as a string', { enabled: 'true' }, 'true or false'],
  ])('rejects %s', async (_label, emergencyPhoneAlert, detail) => {
    const res = await putCallForwarding({
      ...TRANSFERS,
      emergency_phone_alert: emergencyPhoneAlert,
    });

    expect(res.statusCode).toBe(400);
    expect(res.body?.details?.join(' ')).toContain(detail);
  });

  it('turns the same-day booking phone alert on, keeping the transfer rules and the emergency alert', async () => {
    await putCallForwarding({ ...TRANSFERS, emergency_phone_alert: ALERT });

    expect(
      (
        await putCallForwarding({
          same_day_booking_phone_alert: SAME_DAY_ALERT,
        })
      ).statusCode,
    ).toBe(200);

    await expect(stored()).resolves.toEqual({
      ...TRANSFERS,
      emergency_phone_alert: ALERT,
      same_day_booking_phone_alert: SAME_DAY_ALERT,
    });

    await putCallForwarding({ same_day_booking_phone_alert: null });
    await expect(stored()).resolves.toEqual({
      ...TRANSFERS,
      emergency_phone_alert: ALERT,
      same_day_booking_phone_alert: null,
    });
  });

  it.each([
    ['enabled as a string', { enabled: 'true' }, 'true or false'],
    [
      'hours not in HH:MM',
      { enabled: true, time_range: { start: '12pm', end: '17:00' } },
      'time_range.start must be in HH:MM format',
    ],
    [
      'a phone number as phone_number_id',
      { enabled: true, phone_number_id: '+18285550100' },
      'VAPI Phone Number id',
    ],
  ])(
    'rejects a same-day booking alert with %s',
    async (_label, alert, detail) => {
      const res = await putCallForwarding({
        ...TRANSFERS,
        same_day_booking_phone_alert: alert,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body?.details?.join(' ')).toContain(detail);
    },
  );

  it('turns the urgent alert on, keeping the transfer rules and the emergency alert', async () => {
    await putCallForwarding({ ...TRANSFERS, emergency_phone_alert: ALERT });

    expect(
      (await putCallForwarding({ urgent_alert: URGENT_ALERT })).statusCode,
    ).toBe(200);
    await expect(stored()).resolves.toEqual({
      ...TRANSFERS,
      emergency_phone_alert: ALERT,
      urgent_alert: URGENT_ALERT,
    });

    await putCallForwarding({ urgent_alert: null });
    await expect(stored()).resolves.toEqual({
      ...TRANSFERS,
      emergency_phone_alert: ALERT,
      urgent_alert: null,
    });
  });

  it.each([
    ['enabled as a string', { enabled: 'true' }, 'true or false'],
    [
      'a backup number not in E.164',
      {
        enabled: true,
        backup_contacts: [{ name: 'Heather', phone_number: '828-555-0104' }],
      },
      'E.164',
    ],
    [
      'the same backup number twice',
      {
        enabled: true,
        backup_contacts: [
          { name: 'Heather', phone_number: '+15555550104' },
          { name: 'Heather H', phone_number: '+15555550104' },
        ],
      },
      'more than once',
    ],
    [
      'more than 3 backups',
      {
        enabled: true,
        backup_contacts: [1, 2, 3, 4].map((n) => ({
          name: `Backup ${n}`,
          phone_number: `+1555555010${n}`,
        })),
      },
      'at most 3 people',
    ],
    [
      'retry_minutes under 5',
      { enabled: true, retry_minutes: 1 },
      'retry_minutes must be at least 5',
    ],
    [
      'an other_area_hotel_id that is not a hotel id',
      { enabled: true, other_area_hotel_id: '+15555550104' },
      'other_area_hotel_id must be a hotel id (UUID)',
    ],
    [
      'manager_attempts over 5',
      { enabled: true, manager_attempts: 9 },
      'manager_attempts must be at most 5',
    ],
  ])('rejects an urgent alert with %s', async (_label, alert, detail) => {
    const res = await putCallForwarding({ ...TRANSFERS, urgent_alert: alert });

    expect(res.statusCode).toBe(400);
    expect(res.body?.details?.join(' ')).toContain(detail);
  });
});
