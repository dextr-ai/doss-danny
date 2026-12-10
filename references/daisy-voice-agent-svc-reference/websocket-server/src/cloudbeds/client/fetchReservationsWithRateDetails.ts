import { AxiosInstance } from 'axios';
import { KpiStat, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { CloudbedsAPIError } from '../errors';
import {
  CloudbedsApiEnvelope,
  CloudbedsGetReservationsWithRateDetailsQuery,
  CloudbedsReservationWithRateDetails,
} from '../types';
import {
  throwCloudbedsAxiosError,
  unwrapCloudbedsEnvelope,
} from './cloudbedsResponse';

const ENDPOINT = 'getReservationsWithRateDetails';

/**
 * `GET /getReservationsWithRateDetails` on `http` (CloudbedsClient's
 * instance): the listed reservations with the rate each room was booked on
 * and the booking's total, payments and balance. Ids Cloudbeds doesn't know
 * are left out, not an error. Failures are thrown as `CloudbedsAPIError`.
 * https://developers.cloudbeds.com/reference/get_getreservationswithratedetails-2
 */
export async function fetchReservationsWithRateDetails(
  http: Pick<AxiosInstance, 'get'>,
  query: CloudbedsGetReservationsWithRateDetailsQuery,
  ctx: { apiToken: string; hotelId?: string },
): Promise<CloudbedsReservationWithRateDetails[]> {
  try {
    logger.info('Cloudbeds getReservationsWithRateDetails', {
      propertyID: query.propertyID,
      reservationID: query.reservationID,
      hotelId: ctx.hotelId,
    });
    const response = await http.get<
      CloudbedsApiEnvelope<CloudbedsReservationWithRateDetails[]>
    >(`/${ENDPOINT}`, {
      params: query,
      headers: { Authorization: `Bearer ${ctx.apiToken}` },
    });
    const data = unwrapCloudbedsEnvelope(
      response.data,
      ENDPOINT,
      response.status,
    );
    if (!Array.isArray(data)) {
      throw new CloudbedsAPIError(
        `Cloudbeds ${ENDPOINT} returned no reservation list`,
        response.status,
      );
    }
    logKpi({
      stat: KpiStat.CloudbedsApiGetReservationsWithRateDetails,
      value: 1,
      contextName: 'cloudbedsClient',
      clientId: ctx.hotelId,
    });
    return data;
  } catch (error) {
    logKpi({
      stat: KpiStat.CloudbedsApiGetReservationsWithRateDetailsError,
      value: 1,
      contextName: 'cloudbedsClient',
      clientId: ctx.hotelId,
    });
    if (error instanceof CloudbedsAPIError) throw error;
    throwCloudbedsAxiosError(error, ENDPOINT);
  }
}
