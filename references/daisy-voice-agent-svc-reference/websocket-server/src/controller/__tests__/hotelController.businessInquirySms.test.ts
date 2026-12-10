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
const BUSINESS_INQUIRY_SMS = { enabled: true, to: ['+18285550199'] };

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

describe('HotelController call_forwarding_configuration.business_inquiry_sms (pg-mem)', () => {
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

  it('saves it on its own without dropping the forwarding rules', async () => {
    await putForwarding(FORWARDING);

    const res = await putForwarding({
      business_inquiry_sms: BUSINESS_INQUIRY_SMS,
    });

    expect(res.statusCode).toBe(200);
    await expect(stored()).resolves.toEqual({
      ...FORWARDING,
      business_inquiry_sms: BUSINESS_INQUIRY_SMS,
    });
  });

  it('keeps it when the forwarding rules are replaced', async () => {
    await putForwarding({
      ...FORWARDING,
      business_inquiry_sms: BUSINESS_INQUIRY_SMS,
    });
    const newRule = { ...RULE, phone_number: '+18285550122' };

    await putForwarding({ ...FORWARDING, rules: [newRule] });

    await expect(stored()).resolves.toEqual({
      ...FORWARDING,
      rules: [newRule],
      business_inquiry_sms: BUSINESS_INQUIRY_SMS,
    });
  });

  it('replaces it whole, so a number can be removed', async () => {
    await putForwarding({
      ...FORWARDING,
      business_inquiry_sms: {
        enabled: true,
        to: ['+18285550198', '+18285550199'],
      },
    });

    await putForwarding({ business_inquiry_sms: BUSINESS_INQUIRY_SMS });

    await expect(stored()).resolves.toEqual({
      ...FORWARDING,
      business_inquiry_sms: BUSINESS_INQUIRY_SMS,
    });
  });

  it('clears only it with business_inquiry_sms: null', async () => {
    await putForwarding({
      ...FORWARDING,
      business_inquiry_sms: BUSINESS_INQUIRY_SMS,
    });

    await putForwarding({ business_inquiry_sms: null });

    await expect(stored()).resolves.toEqual({
      ...FORWARDING,
      business_inquiry_sms: null,
    });
  });

  it('clears everything with call_forwarding_configuration: null', async () => {
    await putForwarding({
      ...FORWARDING,
      business_inquiry_sms: BUSINESS_INQUIRY_SMS,
    });

    await putForwarding(null);

    await expect(stored()).resolves.toBeNull();
  });

  it('can be set for a hotel without call forwarding', async () => {
    await putForwarding(null);

    await putForwarding({ business_inquiry_sms: BUSINESS_INQUIRY_SMS });

    await expect(stored()).resolves.toEqual({
      business_inquiry_sms: BUSINESS_INQUIRY_SMS,
    });
  });

  it('rejects a number that is not E.164 with a 400 and keeps what was stored', async () => {
    await putForwarding({
      ...FORWARDING,
      business_inquiry_sms: BUSINESS_INQUIRY_SMS,
    });

    const res = await putForwarding({
      business_inquiry_sms: { enabled: true, to: ['(828) 555-0199'] },
    });

    expect(res.statusCode).toBe(400);
    await expect(stored()).resolves.toEqual({
      ...FORWARDING,
      business_inquiry_sms: BUSINESS_INQUIRY_SMS,
    });
  });
});
