import { AxiosInstance } from 'axios';
import { KpiStat, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { CloudbedsAPIError } from '../errors';
import {
  CloudbedsPostRoomAssignRawResponse,
  CloudbedsPostRoomAssignRequest,
} from '../types';
import { encodeForm } from '../utils/formEncode';
import { throwCloudbedsAxiosError } from './cloudbedsResponse';

/**
 * `POST /postRoomAssign` on `http`: assigns (or, with `oldRoomID`, moves) a
 * reservation's room to `newRoomID`. Needs the write:room scope. Failures,
 * including Cloudbeds answering `success: false`, are thrown as
 * `CloudbedsAPIError`.
 * https://developers.cloudbeds.com/reference/post_postroomassign
 */
export async function postRoomAssign(
  http: Pick<AxiosInstance, 'post'>,
  payload: CloudbedsPostRoomAssignRequest,
  ctx: { apiToken: string; hotelId?: string },
): Promise<void> {
  const kpi = (stat: (typeof KpiStat)[keyof typeof KpiStat]) =>
    logKpi({
      stat,
      value: 1,
      contextName: 'cloudbedsClient',
      clientId: ctx.hotelId,
      contextId: payload.reservationID,
    });
  try {
    logger.info('Cloudbeds postRoomAssign', {
      propertyID: payload.propertyID,
      reservationID: payload.reservationID,
      subReservationID: payload.subReservationID,
      newRoomID: payload.newRoomID,
      oldRoomID: payload.oldRoomID,
      hotelId: ctx.hotelId,
    });
    const response = await http.post<CloudbedsPostRoomAssignRawResponse>(
      '/postRoomAssign',
      encodeForm(payload as unknown as Record<string, unknown>),
      {
        headers: {
          Authorization: `Bearer ${ctx.apiToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      },
    );
    const raw = response.data;
    if (!raw || !raw.success) {
      throw new CloudbedsAPIError(
        (raw as { message?: string })?.message ||
          'Cloudbeds postRoomAssign reported failure',
        response.status,
      );
    }
    kpi(KpiStat.CloudbedsApiPostRoomAssign);
  } catch (error) {
    kpi(KpiStat.CloudbedsApiPostRoomAssignError);
    if (error instanceof CloudbedsAPIError) throw error;
    throwCloudbedsAxiosError(error, 'postRoomAssign');
  }
}
