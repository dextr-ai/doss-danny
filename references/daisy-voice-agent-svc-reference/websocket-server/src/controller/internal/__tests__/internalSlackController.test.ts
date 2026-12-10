import { InternalSlackController } from '@/controller/internal/internalSlackController';
import { SlackOAuthService } from '@/services/slack/slackOAuthService';
import { Request, Response } from 'express';

function createResponse() {
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
  return res as unknown as Response & typeof res;
}

function createHarness(hotel: { id: string } | null = { id: 'hotel-1' }) {
  const oauth = {
    buildInstallLink: jest.fn().mockReturnValue({
      url: 'https://daisy.example.com/oauth/slack/connect?state=abc',
      expiresInHours: 72,
    }),
  };
  const hotelRepository = { findById: jest.fn().mockResolvedValue(hotel) };
  const controller = new InternalSlackController(
    oauth as unknown as SlackOAuthService,
    hotelRepository,
  );
  return { controller, oauth, hotelRepository };
}

describe('InternalSlackController.createInstallLink', () => {
  it('returns the install link and its expiry', async () => {
    const { controller, oauth } = createHarness();
    const res = createResponse();

    await controller.createInstallLink(
      { body: { hotelId: ' hotel-1 ' } } as Request,
      res,
    );

    expect(oauth.buildInstallLink).toHaveBeenCalledWith('hotel-1');
    expect(res.status).toHaveBeenCalledWith(200);
    const body = res.json.mock.calls[0][0];
    expect(body.url).toBe(
      'https://daisy.example.com/oauth/slack/connect?state=abc',
    );
    const hours = (new Date(body.expiresAt).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(71.9);
    expect(hours).toBeLessThanOrEqual(72);
  });

  it('answers 400 without a hotel id', async () => {
    const { controller, oauth } = createHarness();
    const res = createResponse();

    await controller.createInstallLink({ body: {} } as Request, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(oauth.buildInstallLink).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown hotel', async () => {
    const { controller, oauth } = createHarness(null);
    const res = createResponse();

    await controller.createInstallLink(
      { body: { hotelId: 'nope' } } as Request,
      res,
    );

    expect(res.status).toHaveBeenCalledWith(404);
    expect(oauth.buildInstallLink).not.toHaveBeenCalled();
  });
});
