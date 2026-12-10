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

const SHEET_URL =
  'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit?gid=0';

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

describe('HotelController availability_sheet_url (pg-mem)', () => {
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

  async function savedUrl(): Promise<string | null | undefined> {
    const res = createResponse();
    await controller.getHotelConfiguration(request(hotelId), res);
    return (res.body?.data as HotelConfiguration).availability_sheet_url;
  }

  it('stores, keeps on unrelated updates, and clears the property sheet link', async () => {
    expect((await put({ availability_sheet_url: SHEET_URL })).statusCode).toBe(
      200,
    );
    expect(await savedUrl()).toBe(SHEET_URL);

    await put({ sms_agent_enabled: true });
    expect(await savedUrl()).toBe(SHEET_URL);

    await put({ availability_sheet_url: null });
    expect(await savedUrl()).toBeNull();
  });

  it('rejects a link that is not a Google Sheet', async () => {
    const res = await put({
      availability_sheet_url: 'https://example.com/hours.csv',
    });

    expect(res.statusCode).toBe(400);
    expect(res.body?.details).toEqual([
      'availability_sheet_url must be a Google Sheets link (https://docs.google.com/spreadsheets/d/...)',
    ]);
    expect(await savedUrl()).toBeFalsy();
  });
});
