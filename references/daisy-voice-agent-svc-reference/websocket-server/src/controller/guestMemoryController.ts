import { Response } from 'express';
import { PHONE_NUMBER_HEADER } from '../constants/header';
import { UserRole } from '../models/User';
import {
  GuestMemoryService,
  guestMemoryService,
} from '../services/guestMemory/guestMemoryService';
import { AuthenticatedRequest } from '../types/customRequest';
import logger from '../utils/logger';
import { handleCoreApiErrorAndSendResponse } from './util/helper';
import { resourceBelongsToTokenHotel } from './util/hotelResourceAccess';

const DEFAULT_BACKFILL_DAYS = 365;

function isAdmin(req: AuthenticatedRequest): boolean {
  return (
    req.user?.role === UserRole.SUPERADMIN || req.user?.role === UserRole.ADMIN
  );
}

/** Staff access to the hotel's guest memories: look one up, forget one, or backfill from past calls. */
export class GuestMemoryController {
  constructor(private service: GuestMemoryService = guestMemoryService) {}

  /** GET /api/hotel/:id/guest-memory (guest phone in X-Phone-Number) — admin of that hotel or superadmin. */
  public getGuestMemory = async (req: AuthenticatedRequest, res: Response) => {
    const { id } = req.params;
    const phone = req.get(PHONE_NUMBER_HEADER)?.trim() ?? '';
    if (!isAdmin(req)) {
      res
        .status(403)
        .json({ error: 'Only admin or superadmin can perform this action' });
      return;
    }
    if (!phone) {
      res.status(400).json({ error: 'X-Phone-Number header is required' });
      return;
    }
    try {
      if (!resourceBelongsToTokenHotel(req, id)) {
        res.status(403).json({ error: 'Not allowed for this hotel' });
        return;
      }
      const result = await this.service.getMemory(id, phone);
      if (!result) {
        res.status(404).json({ error: 'No memory for this guest' });
        return;
      }
      res.status(200).json({ success: true, data: result });
    } catch (err) {
      handleCoreApiErrorAndSendResponse(err, res);
    }
  };

  /** DELETE /api/hotel/:id/guest-memory (guest phone in X-Phone-Number) — forget one guest. */
  public forgetGuestMemory = async (
    req: AuthenticatedRequest,
    res: Response,
  ) => {
    const { id } = req.params;
    const phone = req.get(PHONE_NUMBER_HEADER)?.trim() ?? '';
    if (!isAdmin(req)) {
      res
        .status(403)
        .json({ error: 'Only admin or superadmin can perform this action' });
      return;
    }
    if (!phone) {
      res.status(400).json({ error: 'X-Phone-Number header is required' });
      return;
    }
    try {
      if (!resourceBelongsToTokenHotel(req, id)) {
        res.status(403).json({ error: 'Not allowed for this hotel' });
        return;
      }
      const forgotten = await this.service.forgetGuest(id, phone);
      res.status(200).json({ success: true, forgotten });
    } catch (err) {
      handleCoreApiErrorAndSendResponse(err, res);
    }
  };

  /** POST /api/hotel/:id/guest-memory/backfill { days? } — superadmin; runs in the background. */
  public backfillGuestMemory = async (
    req: AuthenticatedRequest,
    res: Response,
  ) => {
    if (req.user?.role !== UserRole.SUPERADMIN) {
      res
        .status(403)
        .json({ error: 'Only superadmin can perform this action' });
      return;
    }
    const { id } = req.params;
    const rawDays = Number(req.body?.days ?? DEFAULT_BACKFILL_DAYS);
    const days =
      Number.isInteger(rawDays) && rawDays > 0 && rawDays <= 730
        ? rawDays
        : DEFAULT_BACKFILL_DAYS;
    res.status(202).json({ success: true, message: 'Backfill started', days });
    this.service.backfillHotel(id, days).catch((err) =>
      logger.error('Guest memory backfill failed', {
        hotelId: id,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  };
}
