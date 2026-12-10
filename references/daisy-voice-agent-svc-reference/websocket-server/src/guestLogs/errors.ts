import { Response } from 'express';
import { GuestLogsErrorCode } from './contracts';

/** Every /api/guest-logs error this service answers uses this body: { error: { code, message } }. */
export function sendGuestLogsError(
  res: Response,
  status: number,
  code: GuestLogsErrorCode,
  message: string,
): void {
  res.status(status).json({ error: { code, message } });
}
