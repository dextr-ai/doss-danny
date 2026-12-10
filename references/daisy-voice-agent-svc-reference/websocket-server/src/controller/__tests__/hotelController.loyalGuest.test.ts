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

const RULE = {
  priority: 1,
  phone_number: '+18285550111',
  label: 'Heather',
  conditions: { specific_dates: ['2026-11-09'] },
  enabled: true,
};
const FORWARDING = {
  enabled: true,
  default_phone_number: '+18285550100',
  rules: [RULE],
};
const LOYAL_GUEST = {
  enabled: true,
  min_stays: 3,
  sister_hotel_ids: [
    'a1850000-0000-4000-8000-000000000001',
    'a1850000-0000-4000-8000-000000000002',
  ],
};

type TestResponse = Response & {
  statusCode?: number;
  body?: { success: boolean; data: HotelConfiguration | null };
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

describe('HotelController call_forwarding_configuration.loyal_guest (pg-mem)', () => {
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

  async function putForwarding(callForwarding: unknown) {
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

  /** As stored, with the rule ids the service assigns left out. */
  async function stored() {
    const value = (await hotelConfigurationRepository.findByHotelId(hotelId))
      ?.call_forwarding_configuration as unknown;
    const config = typeof value === 'string' ? JSON.parse(value) : value;
    if (!config?.rules) return config;
    return {
      ...config,
      rules: config.rules.map(({ id: _id, ...rule }: { id: string }) => rule),
    };
  }

  it('saves it on its own without dropping the manager-on-duty rules', async () => {
    await putForwarding(FORWARDING);

    const res = await putForwarding({ loyal_guest: LOYAL_GUEST });

    expect(res.statusCode).toBe(200);
    await expect(stored()).resolves.toEqual({
      ...FORWARDING,
      loyal_guest: LOYAL_GUEST,
    });
  });

  it('keeps it when the forwarding rules are replaced', async () => {
    await putForwarding({ ...FORWARDING, loyal_guest: LOYAL_GUEST });
    const newRule = { ...RULE, phone_number: '+18285550122' };

    await putForwarding({ ...FORWARDING, rules: [newRule] });

    await expect(stored()).resolves.toEqual({
      ...FORWARDING,
      rules: [newRule],
      loyal_guest: LOYAL_GUEST,
    });
  });

  it('switches it off with enabled: false, replacing it whole', async () => {
    await putForwarding({ ...FORWARDING, loyal_guest: LOYAL_GUEST });

    await putForwarding({ loyal_guest: { enabled: false } });

    await expect(stored()).resolves.toEqual({
      ...FORWARDING,
      loyal_guest: { enabled: false },
    });
  });

  it('rejects a sister hotel that is not a hotel id with a 400 and keeps what was stored', async () => {
    await putForwarding({ ...FORWARDING, loyal_guest: LOYAL_GUEST });

    const res = await putForwarding({
      loyal_guest: { enabled: true, sister_hotel_ids: ['320939'] },
    });

    expect(res.statusCode).toBe(400);
    await expect(stored()).resolves.toEqual({
      ...FORWARDING,
      loyal_guest: LOYAL_GUEST,
    });
  });
});
