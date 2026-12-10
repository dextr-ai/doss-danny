import { AxiosInstance } from 'axios';
import { KpiStat, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { maskPhone } from '../../utils/maskContact';
import { CloudbedsAPIError, CloudbedsConfigurationError } from '../errors';
import {
  CloudbedsApiEnvelope,
  CloudbedsGetGuestListQuery,
  CloudbedsGuestListEntry,
  CloudbedsGuestListRawData,
} from '../types';
import {
  throwCloudbedsAxiosError,
  unwrapCloudbedsEnvelope,
} from './cloudbedsResponse';

const ENDPOINT = 'getGuestList';
const PHONE_PARAMS = ['guestPhone', 'guestCellPhone'] as const;

/** A guest-list query as it may be logged: the phone filters as their last 4 digits. */
export function maskGuestListParams(params: unknown): unknown {
  if (!params || typeof params !== 'object') return params;
  const masked: Record<string, unknown> = {
    ...(params as Record<string, unknown>),
  };
  for (const key of PHONE_PARAMS) {
    if (masked[key] !== undefined) {
      masked[key] = maskPhone(String(masked[key]));
    }
  }
  return masked;
}

/** A guest list holds names, emails and addresses: only its counts are logged. */
export function summarizeGuestListBody(body: unknown): unknown {
  if (!body || typeof body !== 'object') return '[guest list not logged]';
  const { success, count, total, message } = body as Record<string, unknown>;
  return { success, count, total, message };
}

function guestListRows(data: object): CloudbedsGuestListEntry[] {
  const values: unknown[] = Array.isArray(data) ? data : Object.values(data);
  return values
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .filter(
      (row): row is CloudbedsGuestListEntry => !!row && typeof row === 'object',
    );
}

/**
 * `GET /getGuestList` on `http` (CloudbedsClient's guest-list instance, whose
 * HTTP log masks the phone and keeps only the answer's counts): the first
 * page (at most `pageSize`) of rows for the guests matching the phone filter.
 * A query without a phone filter is refused before calling Cloudbeds, which
 * would read a blank filter as none and return every guest of the property.
 * Failures are thrown as `CloudbedsAPIError`.
 * https://developers.cloudbeds.com/reference/get_getguestlist-2
 */
export async function fetchGuestList(
  http: Pick<AxiosInstance, 'get'>,
  query: CloudbedsGetGuestListQuery,
  ctx: { apiToken: string; hotelId?: string },
  options: { timeoutMs?: number } = {},
): Promise<CloudbedsGuestListEntry[]> {
  if (!query.guestPhone?.trim() && !query.guestCellPhone?.trim()) {
    throw new CloudbedsConfigurationError(
      `Cloudbeds ${ENDPOINT} needs a guestPhone or guestCellPhone filter`,
    );
  }
  try {
    logger.info('Cloudbeds getGuestList', {
      ...(maskGuestListParams(query) as Record<string, unknown>),
      hotelId: ctx.hotelId,
    });
    const response = await http.get<
      CloudbedsApiEnvelope<CloudbedsGuestListRawData>
    >(`/${ENDPOINT}`, {
      params: query,
      headers: { Authorization: `Bearer ${ctx.apiToken}` },
      ...(options.timeoutMs !== undefined && { timeout: options.timeoutMs }),
    });
    const envelope = response.data;
    // No guest matched: Cloudbeds may leave `data` out instead of sending an empty list.
    const data =
      envelope?.success === true && envelope.data == null
        ? []
        : unwrapCloudbedsEnvelope(envelope, ENDPOINT, response.status);
    if (!data || typeof data !== 'object') {
      throw new CloudbedsAPIError(
        `Cloudbeds ${ENDPOINT} returned no guest list`,
        response.status,
      );
    }
    logKpi({
      stat: KpiStat.CloudbedsApiGetGuestList,
      value: 1,
      contextName: 'cloudbedsClient',
      clientId: ctx.hotelId,
    });
    return guestListRows(data);
  } catch (error) {
    logKpi({
      stat: KpiStat.CloudbedsApiGetGuestListError,
      value: 1,
      contextName: 'cloudbedsClient',
      clientId: ctx.hotelId,
    });
    if (error instanceof CloudbedsAPIError) throw error;
    throwCloudbedsAxiosError(error, ENDPOINT);
  }
}
