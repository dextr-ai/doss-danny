import { AgentToolsController } from '@/controller/agentToolsController';
import { DateCheckService } from '@/services/agentTools/dateCheck/dateCheckService';
import { Request, Response } from 'express';

function createResponse() {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  return { res: { status } as unknown as Response, status, json };
}

describe('AgentToolsController.dateCheck', () => {
  const check = jest.fn();
  const controller = new AgentToolsController({
    check,
  } as unknown as DateCheckService);

  beforeEach(() => check.mockReset());

  it('passes a valid body to the date check and returns its answer', async () => {
    check.mockResolvedValue({ status: 'OPEN', instruction: 'ok' });
    const { res, status, json } = createResponse();
    const body = {
      sheet_url:
        ' https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit ',
      date: '2026-11-13',
      time: null,
      day_of_week_said: 'Friday',
      caller: 'ignored',
    };

    await controller.dateCheck({ body } as Request, res);

    expect(check).toHaveBeenCalledWith({
      sheet_url:
        'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit',
      date: '2026-11-13',
      day_of_week_said: 'Friday',
    });
    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({ status: 'OPEN', instruction: 'ok' });
  });

  it('takes the time from requested_time over the clock Vapi puts in time', async () => {
    const sheet_url =
      'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit';
    check.mockResolvedValue({ status: 'OPEN', instruction: 'ok' });

    await controller.dateCheck(
      {
        body: {
          sheet_url,
          date: '2026-11-26',
          requested_time: '13:00',
          time: '2:55 PM UTC',
        },
      } as Request,
      createResponse().res,
    );
    await controller.dateCheck(
      {
        body: { sheet_url, date: '2026-11-26', requested_time: null },
      } as Request,
      createResponse().res,
    );

    expect(check).toHaveBeenNthCalledWith(1, {
      sheet_url,
      date: '2026-11-26',
      time: '13:00',
    });
    expect(check).toHaveBeenNthCalledWith(2, { sheet_url, date: '2026-11-26' });
  });

  it('rejects a body without a Google Sheets link or a date', async () => {
    const { res, status, json } = createResponse();

    await controller.dateCheck(
      { body: { sheet_url: 'https://example.com/calendar.csv' } } as Request,
      res,
    );

    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith({
      error: 'Validation failed',
      details: [
        'sheet_url must be a Google Sheets link (https://docs.google.com/spreadsheets/d/...)',
        'date is required (YYYY-MM-DD)',
      ],
    });
    expect(check).not.toHaveBeenCalled();
  });
});
