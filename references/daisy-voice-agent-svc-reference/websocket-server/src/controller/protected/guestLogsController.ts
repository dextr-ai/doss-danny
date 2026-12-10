import { Response } from 'express';
import { GuestLogsHotel } from '../../guestLogs/contracts';
import { sendGuestLogsError } from '../../guestLogs/errors';
import {
  GuestLogsService,
  guestLogsService,
} from '../../guestLogs/guestLogsService';
import { GuestLogsRequestError } from '../../guestLogs/queryValidation';
import { AuthenticatedRequest } from '../../types/customRequest';
import { KpiStat, KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';

/**
 * Read-only guest conversation logs (GET /api/guest-logs/...), called by the api-gateway with a core JWT.
 * The hotel is always the one authMiddleware took from the token's businessEnts
 * (req.user.hotel_id); a hotel id in the query or path is never read.
 */
export class GuestLogsController {
  constructor(
    private readonly service: Pick<
      GuestLogsService,
      | 'findHotel'
      | 'listCalls'
      | 'getCall'
      | 'listConversations'
      | 'getConversation'
      | 'getDailyVolumes'
    > = guestLogsService,
  ) {}

  /** GET /api/guest-logs/calls?from&to&page&limit */
  async listCalls(req: AuthenticatedRequest, res: Response): Promise<void> {
    await this.respond(req, res, 'calls', (hotel) =>
      this.service.listCalls(hotel, req.query),
    );
  }

  /** GET /api/guest-logs/calls/:id */
  async getCall(req: AuthenticatedRequest, res: Response): Promise<void> {
    await this.respond(req, res, 'callDetail', async (hotel) => ({
      data: await this.service.getCall(hotel, req.params.id),
    }));
  }

  /** GET /api/guest-logs/conversations?channel&from&to&page&limit */
  async listConversations(
    req: AuthenticatedRequest,
    res: Response,
  ): Promise<void> {
    await this.respond(req, res, 'conversations', (hotel) =>
      this.service.listConversations(hotel, req.query),
    );
  }

  /** GET /api/guest-logs/conversations/:id */
  async getConversation(
    req: AuthenticatedRequest,
    res: Response,
  ): Promise<void> {
    await this.respond(req, res, 'conversationDetail', async (hotel) => ({
      data: await this.service.getConversation(hotel, req.params.id),
    }));
  }

  /** GET /api/guest-logs/daily-volumes?from&to */
  async getDailyVolumes(
    req: AuthenticatedRequest,
    res: Response,
  ): Promise<void> {
    await this.respond(req, res, 'dailyVolumes', async (hotel) => ({
      data: await this.service.getDailyVolumes(hotel, req.query),
    }));
  }

  /** Answers the request and counts it once: ok (200), refused (4xx) or failed (500). */
  private async respond(
    req: AuthenticatedRequest,
    res: Response,
    route: string,
    load: (hotel: GuestLogsHotel) => Promise<unknown>,
  ): Promise<void> {
    const contextName = `guestLogs.${route}`;
    // A system-admin core token with no Daisy hotel in its businessEnts gets no hotel_id.
    const hotelId = req.user?.hotel_id;
    const count = (stat: KpiStatValue, clientId = hotelId) =>
      logKpi({ stat, value: 1, contextName, clientId });
    if (!hotelId) {
      sendGuestLogsError(
        res,
        403,
        'forbidden',
        'This token is not scoped to a hotel',
      );
      count(KpiStat.GuestLogsRequestRefused);
      return;
    }
    try {
      const hotel = await this.service.findHotel(hotelId);
      if (!hotel) {
        sendGuestLogsError(res, 404, 'not_found', 'Hotel not found');
        count(KpiStat.GuestLogsRequestRefused);
        return;
      }
      const body = await load(hotel);
      res.status(200).json(body);
      count(KpiStat.GuestLogsRequest, hotel.hotel_id);
    } catch (error) {
      if (error instanceof GuestLogsRequestError) {
        sendGuestLogsError(res, error.status, error.code, error.message);
        count(KpiStat.GuestLogsRequestRefused);
        return;
      }
      logger.error(
        `${contextName}: request failed for hotel ${hotelId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      sendGuestLogsError(
        res,
        500,
        'internal_error',
        'Something went wrong on our side. Please try again.',
      );
      count(KpiStat.GuestLogsRequestFailed);
    }
  }
}

export const guestLogsController = new GuestLogsController();
