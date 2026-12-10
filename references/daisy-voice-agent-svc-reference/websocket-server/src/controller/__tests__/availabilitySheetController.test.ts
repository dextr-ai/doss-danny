import { AvailabilitySheetController } from '@/controller/protected/availabilitySheetController';
import { UserRole } from '@/models/User';
import { AvailabilitySheetService } from '@/services/agentTools/availabilitySheet/availabilitySheetService';
import { AuthenticatedRequest } from '@/types/customRequest';
import { Response } from 'express';

const OWN_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const OWN_URL = `https://docs.google.com/spreadsheets/d/${OWN_ID}/edit?gid=0`;
const OTHER_URL =
  'https://docs.google.com/spreadsheets/d/1ZzZzZzZzZzZzZzZzZzZzZzZzZzZzZzZzZz/edit';

function createResponse() {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  return { res: { status } as unknown as Response, status, json };
}

function request(body: unknown, hotelId?: string): AuthenticatedRequest {
  return {
    body,
    user: {
      id: 'doss@dextr.ai',
      username: 'doss@dextr.ai',
      role: UserRole.ADMIN,
      ...(hotelId ? { hotel_id: hotelId } : {}),
    },
  } as AuthenticatedRequest;
}

describe('AvailabilitySheetController', () => {
  const read = jest.fn();
  const write = jest.fn();
  const check = jest.fn();
  const findByHotelId = jest.fn();
  const controller = new AvailabilitySheetController(
    { read, write } as unknown as AvailabilitySheetService,
    { check },
    { findByHotelId },
  );

  beforeEach(() => {
    [read, write, check, findByHotelId].forEach((m) => m.mockReset());
    findByHotelId.mockImplementation(async (hotelId: string) =>
      hotelId === 'henderson' ? { availability_sheet_url: OWN_URL } : null,
    );
  });

  it("reads the token hotel's own saved sheet", async () => {
    read.mockResolvedValue({ Blocked: [['from_date']] });
    const { res, status, json } = createResponse();

    await controller.read(request({ sheet_url: OWN_URL }, 'henderson'), res);

    expect(read).toHaveBeenCalledWith(OWN_ID);
    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({
      sheet_url: OWN_URL,
      tabs: { Blocked: [['from_date']] },
    });
  });

  it("refuses another hotel's sheet, a hotel with no saved sheet, and a token without a hotel", async () => {
    for (const [body, hotelId] of [
      [{ sheet_url: OTHER_URL, tab: 'Blocked', rows: [['a']] }, 'henderson'],
      [{ sheet_url: OWN_URL, tab: 'Blocked', rows: [['a']] }, 'other-hotel'],
      [{ sheet_url: OWN_URL, tab: 'Blocked', rows: [['a']] }, undefined],
    ] as const) {
      const { res, status } = createResponse();
      await controller.write(request(body, hotelId), res);
      expect(status).toHaveBeenCalledWith(403);
    }
    expect(write).not.toHaveBeenCalled();
  });

  it('passes a valid write through and answers with its status', async () => {
    write.mockResolvedValue({ ok: false, status: 422, problems: ['bad row'] });
    const { res, status } = createResponse();
    const rows = [
      ['from_date', 'to_date'],
      ['2026-12-24', 2026],
    ];

    await controller.write(
      request({ sheet_url: OWN_URL, tab: 'Blocked', rows }, 'henderson'),
      res,
    );

    expect(write).toHaveBeenCalledWith(OWN_ID, 'Blocked', [
      ['from_date', 'to_date'],
      ['2026-12-24', '2026'],
    ]);
    expect(status).toHaveBeenCalledWith(422);
  });

  it('runs a fresh date check on the own sheet only', async () => {
    check.mockResolvedValue({ status: 'BLOCKED' });
    const { res, status } = createResponse();

    await controller.dateCheck(
      request(
        { sheet_url: OWN_URL, date: '2026-12-24', fresh: true },
        'henderson',
      ),
      res,
    );

    expect(check).toHaveBeenCalledWith({
      sheet_url: OWN_URL,
      date: '2026-12-24',
      fresh: true,
    });
    expect(status).toHaveBeenCalledWith(200);
  });

  it("uses the hotel's saved sheet when no sheet link is sent", async () => {
    read.mockResolvedValue({});
    check.mockResolvedValue({ status: 'OPEN' });
    const readRes = createResponse();
    const checkRes = createResponse();

    await controller.read(request({}, 'henderson'), readRes.res);
    await controller.dateCheck(
      request({ date: '2026-12-24', requested_time: '18:00' }, 'henderson'),
      checkRes.res,
    );

    expect(read).toHaveBeenCalledWith(OWN_ID);
    expect(readRes.json).toHaveBeenCalledWith({ sheet_url: OWN_URL, tabs: {} });
    expect(check).toHaveBeenCalledWith({
      sheet_url: OWN_URL,
      date: '2026-12-24',
      time: '18:00',
    });
  });

  it('rejects a sheet link that is not a Google Sheets link before any lookup', async () => {
    const { res, status } = createResponse();
    await controller.read(
      request({ sheet_url: 'https://example.com/x' }, 'henderson'),
      res,
    );
    expect(status).toHaveBeenCalledWith(400);
    expect(findByHotelId).not.toHaveBeenCalled();
  });

  it('refuses a write larger than a calendar tab can be', async () => {
    const { res, status } = createResponse();
    const rows = Array.from({ length: 1001 }, () => ['x']);
    await controller.write(request({ tab: 'Blocked', rows }, 'henderson'), res);
    expect(status).toHaveBeenCalledWith(400);
    expect(write).not.toHaveBeenCalled();
  });
});
