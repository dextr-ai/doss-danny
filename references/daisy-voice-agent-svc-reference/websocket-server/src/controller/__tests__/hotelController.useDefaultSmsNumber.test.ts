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

type TestResponse = Response & {
  statusCode?: number;
  body?: Record<string, unknown>;
};

function createResponse(): TestResponse {
  const res = {} as TestResponse;
  res.status = ((code: number) => {
    res.statusCode = code;
    return res;
  }) as Response['status'];
  res.json = ((payload: Record<string, unknown>) => {
    res.body = payload;
    return res;
  }) as Response['json'];
  return res;
}

function request(
  hotelId: string,
  body: Record<string, unknown> = {},
): AuthenticatedRequest {
  return {
    params: { id: hotelId },
    body,
    user: { id: 'user-1', username: 'superadmin', role: UserRole.SUPERADMIN },
  } as unknown as AuthenticatedRequest;
}

describe('HotelController use_default_sms_number (pg-mem)', () => {
  const ctx = installPgMemTestContext();
  const hotelId = RESERVATION_FLOW_FIXTURE_IDS.hotelId;
  let controller: HotelController;

  beforeEach(() => {
    const hotelRepository = new HotelRepository(ctx.knex);
    const hotelConfigurationRepository = new HotelConfigurationRepository(
      ctx.knex,
    );
    const hotelConfigurationService = new HotelConfigurationService(
      hotelConfigurationRepository,
      hotelRepository,
      {
        syncStructuredOutputs: jest.fn().mockResolvedValue(undefined),
      } as unknown as VapiAssistantService,
    );
    controller = new HotelController(
      new HotelService(hotelRepository, hotelConfigurationRepository),
      hotelConfigurationService,
    );
  });

  async function put(body: Record<string, unknown>): Promise<TestResponse> {
    const res = createResponse();
    await controller.updateHotelConfiguration(request(hotelId, body), res);
    return res;
  }

  async function savedFlag(): Promise<boolean | undefined> {
    const res = createResponse();
    await controller.getHotelConfiguration(request(hotelId), res);
    return (res.body?.data as HotelConfiguration).use_default_sms_number;
  }

  it('is off when never set', async () => {
    expect(await savedFlag()).toBeFalsy();
  });

  it('turns on, keeps on unrelated updates, and turns off', async () => {
    expect((await put({ use_default_sms_number: true })).statusCode).toBe(200);
    expect(await savedFlag()).toBe(true);

    await put({ sms_agent_enabled: true });
    expect(await savedFlag()).toBe(true);

    await put({ use_default_sms_number: false });
    expect(await savedFlag()).toBe(false);
  });

  it.each(['true', 'false', '+15559990000'])(
    'rejects %j, which is not a boolean',
    async (value) => {
      const res = await put({ use_default_sms_number: value });

      expect(res.statusCode).toBe(400);
      expect(res.body?.details).toEqual([
        'use_default_sms_number must be a boolean',
      ]);
      expect(await savedFlag()).toBeFalsy();
    },
  );
});
