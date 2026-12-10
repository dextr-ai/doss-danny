import { Response } from 'express';
import {
  CONVERSATIONS_SEND_PERMISSION,
  GuestMessageError,
  GuestMessageErrorCode,
} from '../../guestMessages/contracts';
import {
  GuestMessageService,
  guestMessageService,
} from '../../guestMessages/guestMessageService';
import { AuthenticatedRequest } from '../../types/customRequest';
import { KpiStat, KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';

export function sendGuestMessageError(
  res: Response,
  status: number,
  code: GuestMessageErrorCode,
  message: string,
): void {
  res.status(status).json({ error: { code, message } });
}

/**
 * POST /api/guest-conversations/:id/messages, called by the api-gateway with the core JWT of a
 * client's API key. The hotel is the token's (req.user.hotel_id); the key's automation user must
 * hold conversations:send. Logs who sent and where, never the text or the guest's number.
 */
export class GuestMessagesController {
  constructor(
    private readonly service: Pick<
      GuestMessageService,
      'send'
    > = guestMessageService,
  ) {}

  async send(req: AuthenticatedRequest, res: Response): Promise<void> {
    const contextName = 'guestMessages.send';
    const hotelId = req.user?.hotel_id;
    const sender = req.user?.id;
    const conversationId = String(req.params.id ?? '');
    const requestId = req.get('X-Request-Id') ?? null;
    const count = (stat: KpiStatValue) =>
      logKpi({
        stat,
        value: 1,
        contextName,
        clientId: hotelId,
        contextId: conversationId,
      });

    if (!hotelId || !sender) {
      sendGuestMessageError(
        res,
        403,
        'forbidden',
        'This token is not scoped to a hotel',
      );
      count(KpiStat.GuestMessageRefused);
      return;
    }
    if (
      !(req.user?.permissions ?? []).includes(CONVERSATIONS_SEND_PERMISSION)
    ) {
      sendGuestMessageError(
        res,
        403,
        'forbidden',
        'This API key can only read. Ask Dextr to allow it to send messages',
      );
      count(KpiStat.GuestMessageRefused);
      logger.warn(
        `${contextName}: refused (no ${CONVERSATIONS_SEND_PERMISSION}) sender=${sender} hotel=${hotelId} conversation=${conversationId} request=${requestId}`,
      );
      return;
    }
    try {
      const result = await this.service.send({
        hotelId,
        conversationId,
        body: req.body,
        dryRun: req.query.dry_run,
      });
      if (result.kind === 'preview') {
        res.status(200).json({ data: result.data });
        count(KpiStat.GuestMessagePreviewed);
        return;
      }
      count(KpiStat.GuestMessageSent);
      logger.info(
        `${contextName}: sent sender=${sender} hotel=${hotelId} conversation=${conversationId} request=${requestId}`,
      );
      res.status(201).json({ data: result.data });
    } catch (error) {
      if (error instanceof GuestMessageError) {
        sendGuestMessageError(res, error.status, error.code, error.message);
        count(KpiStat.GuestMessageRefused);
        logger.warn(
          `${contextName}: refused ${error.status} ${error.code} sender=${sender} hotel=${hotelId} conversation=${conversationId} request=${requestId}`,
        );
        return;
      }
      logger.error(
        `${contextName}: failed sender=${sender} hotel=${hotelId} conversation=${conversationId} request=${requestId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      sendGuestMessageError(
        res,
        500,
        'internal_error',
        'The message could not be sent. It was not delivered; you can retry',
      );
      count(KpiStat.GuestMessageFailed);
    }
  }
}

export const guestMessagesController = new GuestMessagesController();
