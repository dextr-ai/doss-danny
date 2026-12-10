import { Response } from 'express';
import {
  CONVERSATIONS_SEND_PERMISSION,
  GuestEscalationError,
} from '../../guestEscalations/contracts';
import {
  GuestEscalationService,
  guestEscalationService,
} from '../../guestEscalations/guestEscalationService';
import { GuestLogsRequestError } from '../../guestLogs/queryValidation';
import { AuthenticatedRequest } from '../../types/customRequest';
import { KpiStat, KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';

export function sendGuestEscalationError(
  res: Response,
  status: number,
  code: string,
  message: string,
): void {
  res.status(status).json({ error: { code, message } });
}

/**
 * GET /api/guest-escalations, GET /api/guest-escalations/:id and POST /api/guest-escalations/:id/status,
 * called by the api-gateway with the core JWT of a client's API key. The hotel is the token's
 * (req.user.hotel_id); the status change also needs conversations:send. Logs who and which
 * escalation, never the escalation text or the guest's number.
 */
export class GuestEscalationsController {
  constructor(
    private readonly service: Pick<
      GuestEscalationService,
      'list' | 'get' | 'setStatus'
    > = guestEscalationService,
  ) {}

  async list(req: AuthenticatedRequest, res: Response): Promise<void> {
    await this.respond(req, res, 'list', false, (hotelId) =>
      this.service.list(hotelId, req.query),
    );
  }

  async get(req: AuthenticatedRequest, res: Response): Promise<void> {
    await this.respond(req, res, 'get', false, async (hotelId) => ({
      data: await this.service.get(hotelId, String(req.params.id)),
    }));
  }

  async setStatus(req: AuthenticatedRequest, res: Response): Promise<void> {
    await this.respond(req, res, 'setStatus', true, async (hotelId) => {
      const data = await this.service.setStatus({
        hotelId,
        id: String(req.params.id),
        body: req.body,
        dryRun: req.query.dry_run,
      });
      logKpi({
        stat: data.dry_run
          ? KpiStat.GuestEscalationStatusUnchanged
          : data.changed
            ? KpiStat.GuestEscalationStatusChanged
            : KpiStat.GuestEscalationStatusUnchanged,
        value: 1,
        contextName: 'guestEscalations.setStatus',
        clientId: hotelId,
        contextId: data.id,
      });
      if (data.changed && !data.chat_updated) {
        logKpi({
          stat: KpiStat.GuestEscalationAlertUpdateFailed,
          value: 1,
          contextName: 'guestEscalations.setStatus',
          clientId: hotelId,
          contextId: data.id,
        });
      }
      return { data };
    });
  }

  private async respond(
    req: AuthenticatedRequest,
    res: Response,
    route: string,
    needsSend: boolean,
    run: (hotelId: string) => Promise<unknown>,
  ): Promise<void> {
    const contextName = `guestEscalations.${route}`;
    const hotelId = req.user?.hotel_id;
    const sender = req.user?.id;
    const requestId = req.get('X-Request-Id') ?? null;
    const count = (stat: KpiStatValue) =>
      logKpi({
        stat,
        value: 1,
        contextName,
        clientId: hotelId,
        contextId: req.params.id,
      });
    if (!hotelId) {
      sendGuestEscalationError(
        res,
        403,
        'forbidden',
        'This token is not scoped to a hotel',
      );
      count(KpiStat.GuestEscalationsRefused);
      return;
    }
    if (
      needsSend &&
      !(req.user?.permissions ?? []).includes(CONVERSATIONS_SEND_PERMISSION)
    ) {
      sendGuestEscalationError(
        res,
        403,
        'forbidden',
        'This API key can only read. Ask Dextr to allow it to update escalations',
      );
      count(KpiStat.GuestEscalationsRefused);
      logger.warn(
        `${contextName}: refused (no ${CONVERSATIONS_SEND_PERMISSION}) sender=${sender} hotel=${hotelId} escalation=${req.params.id} request=${requestId}`,
      );
      return;
    }
    try {
      const body = await run(hotelId);
      res.status(200).json(body);
      if (!needsSend) count(KpiStat.GuestEscalationsRead);
    } catch (error) {
      if (
        error instanceof GuestEscalationError ||
        error instanceof GuestLogsRequestError
      ) {
        sendGuestEscalationError(res, error.status, error.code, error.message);
        count(KpiStat.GuestEscalationsRefused);
        return;
      }
      logger.error(
        `${contextName}: failed sender=${sender} hotel=${hotelId} escalation=${req.params.id} request=${requestId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      sendGuestEscalationError(
        res,
        500,
        'internal_error',
        'Something went wrong on our side. Please try again.',
      );
      count(KpiStat.GuestEscalationsFailed);
    }
  }
}

export const guestEscalationsController = new GuestEscalationsController();
