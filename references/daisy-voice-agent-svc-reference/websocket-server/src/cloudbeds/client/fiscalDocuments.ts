/* global URL */
import { AxiosError, AxiosInstance } from 'axios';
import { KpiStat, KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { maskEmail, maskEmailAddresses } from '../../utils/maskContact';
import { CloudbedsAPIError } from '../errors';
import {
  CloudbedsAccountingTransactionsPage,
  CloudbedsCreateInvoiceRequest,
  CloudbedsFiscalDocument,
  CloudbedsFiscalDocumentsPage,
} from '../types';

const FISCAL_DOCUMENTS = '/fiscal-document/v1/fiscal-documents';
const ACCOUNTING_TRANSACTIONS = '/accounting/v1.0/transactions';

/** Fiscal documents asked for per page: Cloudbeds' maximum. */
const FISCAL_DOCUMENTS_PAGE_SIZE = 100;
/**
 * Pages read before giving up. Not finding a stay's invoice would create a
 * second one, so a stay with more documents than this fails the lookup.
 */
const FISCAL_DOCUMENTS_MAX_PAGES = 3;

export interface CloudbedsFiscalCallContext {
  apiToken: string;
  /** Sent as `X-Property-ID`, which these APIs require. */
  propertyID: string;
  /** For logs and KPIs. */
  hotelId?: string;
}

export interface CloudbedsFiscalRequestOptions {
  /** Abandons the request after this long (axios `timeout`). */
  timeoutMs?: number;
}

/**
 * The host the fiscal-document and accounting APIs live on: the origin of
 * `CLOUDBEDS_BASE_URL` (`https://api.cloudbeds.com/api/v1.3` →
 * `https://api.cloudbeds.com`). '' when it isn't a URL.
 */
export function cloudbedsApiOrigin(baseUrl: string): string {
  try {
    return new URL(baseUrl).origin;
  } catch {
    return '';
  }
}

/**
 * A request or answer of these APIs as it may be logged: ids, kinds,
 * statuses and counts. Email addresses are masked, and recipients' names,
 * transaction descriptions and amounts are left out.
 */
export function summarizeFiscalApiBody(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return '[fiscal document body not logged]';
  }
  const data = body as Record<string, unknown>;
  const summary = pick(data, [
    'id',
    'kind',
    'status',
    'sourceId',
    'sourceKind',
    'filters',
    'limit',
    'nextPageToken',
    'errorCode',
  ]);
  if (Array.isArray(data.emails)) {
    summary.emails = data.emails.map((email) =>
      typeof email === 'string' ? maskEmail(email) : '[not logged]',
    );
  }
  if (data.recipient && typeof data.recipient === 'object') {
    summary.recipient = pick(data.recipient as Record<string, unknown>, [
      'type',
      'id',
    ]);
  }
  if (Array.isArray(data.fiscalDocuments)) {
    summary.fiscalDocuments = data.fiscalDocuments.map((document) =>
      pick(asRecord(document), [
        'id',
        'kind',
        'status',
        'sourceIdentifier',
        'createdAt',
      ]),
    );
  }
  if (Array.isArray(data.transactions)) {
    summary.transactions = data.transactions.map((transaction) =>
      pick(asRecord(transaction), [
        'id',
        'sourceId',
        'sourceKind',
        'sourceIdentifier',
      ]),
    );
  }
  return summary;
}

/**
 * `GET /fiscal-document/v1/fiscal-documents?sourceKind=RESERVATION&sourceIdentifiers=<id>`:
 * every fiscal document (invoices, receipts, credit notes, ...) of the
 * reservation, following `nextPageToken` for up to
 * {@link FISCAL_DOCUMENTS_MAX_PAGES} pages. Needs read:reservation. Throws
 * `CloudbedsAPIError` on a failure, on more pages than that, and on an
 * answer that isn't a list of documents of this reservation, so a document
 * of another stay is never taken for this one's. Each page request is
 * counted on its own, as a call or an error.
 */
export async function fetchReservationFiscalDocuments(
  http: Pick<AxiosInstance, 'get'>,
  reservationId: string,
  ctx: CloudbedsFiscalCallContext,
  options: CloudbedsFiscalRequestOptions = {},
): Promise<CloudbedsFiscalDocument[]> {
  const endpoint = 'getFiscalDocuments';
  const documents: CloudbedsFiscalDocument[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < FISCAL_DOCUMENTS_MAX_PAGES; page++) {
    const requestToken = pageToken;
    const answer = await withKpis(
      endpoint,
      KpiStat.CloudbedsApiGetFiscalDocuments,
      KpiStat.CloudbedsApiGetFiscalDocumentsError,
      ctx,
      reservationId,
      async () => {
        const response = await http.get<CloudbedsFiscalDocumentsPage>(
          FISCAL_DOCUMENTS,
          {
            params: {
              sourceKind: 'RESERVATION',
              sourceIdentifiers: reservationId,
              limit: FISCAL_DOCUMENTS_PAGE_SIZE,
              ...(requestToken && { pageToken: requestToken }),
            },
            headers: headers(ctx),
            ...timeout(options),
          },
        );
        return {
          rows: reservationDocuments(response, reservationId, endpoint),
          nextPageToken: response.data?.nextPageToken || undefined,
        };
      },
    );
    documents.push(...answer.rows);
    pageToken = answer.nextPageToken;
    if (!pageToken) return documents;
  }
  // Every page was answered, but a missed invoice would make a second one.
  const incomplete = new CloudbedsAPIError(
    `Cloudbeds ${endpoint}: more than ${FISCAL_DOCUMENTS_MAX_PAGES} pages of documents for one reservation`,
    502,
  );
  logger.error('Cloudbeds fiscal documents not read in full', {
    endpoint,
    hotelId: ctx.hotelId,
    reservationId,
    pages: FISCAL_DOCUMENTS_MAX_PAGES,
  });
  throw incomplete;
}

/** A page's documents, each checked to be one of this reservation's; throws on anything else. */
function reservationDocuments(
  response: { status: number; data?: CloudbedsFiscalDocumentsPage },
  reservationId: string,
  endpoint: string,
): CloudbedsFiscalDocument[] {
  const rows = response.data?.fiscalDocuments;
  if (!Array.isArray(rows)) {
    throw unexpected(endpoint, 'no fiscalDocuments list', response);
  }
  return rows.map((row) => {
    const document = fiscalDocument(row);
    if (!document || document.sourceIdentifier !== reservationId) {
      throw unexpected(
        endpoint,
        'a document without an id, or of another reservation',
        response,
      );
    }
    return document;
  });
}

/**
 * `POST /fiscal-document/v1/fiscal-documents/{id}/email`: Cloudbeds emails
 * the document to `emails`. Needs write:reservation. Resolves only on a 2xx;
 * anything else throws `CloudbedsAPIError`.
 */
export async function emailFiscalDocument(
  http: Pick<AxiosInstance, 'post'>,
  documentId: string,
  emails: string[],
  ctx: CloudbedsFiscalCallContext,
  options: CloudbedsFiscalRequestOptions = {},
): Promise<void> {
  await withKpis(
    'emailFiscalDocument',
    KpiStat.CloudbedsApiEmailFiscalDocument,
    KpiStat.CloudbedsApiEmailFiscalDocumentError,
    ctx,
    documentId,
    () =>
      http.post(
        `${FISCAL_DOCUMENTS}/${encodeURIComponent(documentId)}/email`,
        { emails },
        { headers: headers(ctx), ...timeout(options) },
      ),
  );
}

/**
 * `POST /accounting/v1.0/transactions`, filtered on the reservation id: the
 * `sourceId` of its first transaction, which is Cloudbeds' internal
 * reservation id (`getReservation` doesn't return it) that an invoice is
 * created on; null when the reservation has no transactions. Needs
 * read:payment. Throws `CloudbedsAPIError` on a failure or an unexpected
 * answer (no list, a transaction of another reservation, or a `sourceId`
 * that isn't a positive whole number).
 */
export async function fetchReservationSourceId(
  http: Pick<AxiosInstance, 'post'>,
  reservationId: string,
  ctx: CloudbedsFiscalCallContext,
  options: CloudbedsFiscalRequestOptions = {},
): Promise<number | null> {
  const endpoint = 'getAccountingTransactions';
  return withKpis(
    endpoint,
    KpiStat.CloudbedsApiGetAccountingTransactions,
    KpiStat.CloudbedsApiGetAccountingTransactionsError,
    ctx,
    reservationId,
    async () => {
      const response = await http.post<CloudbedsAccountingTransactionsPage>(
        ACCOUNTING_TRANSACTIONS,
        {
          filters: {
            and: [
              {
                field: 'source_identifier',
                operator: 'equals',
                value: reservationId,
              },
              {
                field: 'source_kind',
                operator: 'equals',
                value: 'RESERVATION',
              },
            ],
          },
          limit: 1,
        },
        { headers: headers(ctx), ...timeout(options) },
      );
      const transactions = response.data?.transactions;
      if (!Array.isArray(transactions)) {
        throw unexpected(endpoint, 'no transactions list', response);
      }
      if (transactions.length === 0) return null;
      const [first] = transactions;
      const sourceId = cloudbedsIntegerId(first?.sourceId);
      if (
        sourceId === null ||
        (first.sourceIdentifier !== undefined &&
          String(first.sourceIdentifier) !== reservationId) ||
        (first.sourceKind !== undefined && first.sourceKind !== 'RESERVATION')
      ) {
        throw unexpected(
          endpoint,
          'a transaction without a reservation source id, or of another reservation',
          response,
        );
      }
      return sourceId;
    },
  );
}

/**
 * `POST /fiscal-document/v1/fiscal-documents/invoice`: creates the
 * invoice, which Cloudbeds emails to `request.emails` once it is ready.
 * Needs write:reservation. Never retried: a retry could make a second
 * invoice. Throws `CloudbedsAPIError` on a failure or an answer without the
 * new document's id.
 */
export async function createReservationInvoice(
  http: Pick<AxiosInstance, 'post'>,
  request: CloudbedsCreateInvoiceRequest,
  ctx: CloudbedsFiscalCallContext,
  options: CloudbedsFiscalRequestOptions = {},
): Promise<CloudbedsFiscalDocument> {
  const endpoint = 'createInvoice';
  return withKpis(
    endpoint,
    KpiStat.CloudbedsApiCreateInvoice,
    KpiStat.CloudbedsApiCreateInvoiceError,
    ctx,
    String(request.sourceId),
    async () => {
      const response = await http.post<unknown>(
        `${FISCAL_DOCUMENTS}/invoice`,
        request,
        { headers: headers(ctx), ...timeout(options) },
      );
      const document = fiscalDocument(response.data);
      if (!document) {
        throw unexpected(endpoint, 'no document id', response);
      }
      return document;
    },
  );
}

function headers(ctx: CloudbedsFiscalCallContext): Record<string, string> {
  return {
    Authorization: `Bearer ${ctx.apiToken}`,
    'X-Property-ID': ctx.propertyID,
  };
}

function timeout(options: CloudbedsFiscalRequestOptions): {
  timeout?: number;
} {
  return options.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {};
}

/**
 * Runs `call`, counting it under `success` or `failure`, and turns any
 * failure into a `CloudbedsAPIError` whose message has no email address.
 */
async function withKpis<T>(
  endpoint: string,
  success: KpiStatValue,
  failure: KpiStatValue,
  ctx: CloudbedsFiscalCallContext,
  contextId: string,
  call: () => Promise<T>,
): Promise<T> {
  const kpi = (stat: KpiStatValue) =>
    logKpi({
      stat,
      value: 1,
      contextName: 'cloudbedsClient',
      clientId: ctx.hotelId,
      contextId,
    });
  try {
    logger.info(`Cloudbeds ${endpoint}`, {
      propertyID: ctx.propertyID,
      hotelId: ctx.hotelId,
      id: contextId,
    });
    const result = await call();
    kpi(success);
    return result;
  } catch (error) {
    kpi(failure);
    throw asCloudbedsError(error, endpoint);
  }
}

/** A failed request as a `CloudbedsAPIError`, logged with any email address in Cloudbeds' message masked. */
function asCloudbedsError(error: unknown, endpoint: string): CloudbedsAPIError {
  if (error instanceof CloudbedsAPIError) return error;
  const axiosError = error as AxiosError<Record<string, unknown>>;
  const response = axiosError?.response;
  if (!response) {
    const message = maskEmailAddresses(
      error instanceof Error ? error.message : String(error),
    );
    logger.error('Cloudbeds network error', {
      endpoint,
      code: axiosError?.code,
      message,
    });
    return new CloudbedsAPIError(
      `Network error connecting to Cloudbeds ${endpoint}: ${message}`,
      500,
    );
  }
  const data = asRecord(response.data);
  const upstream = maskEmailAddresses(
    String(data.message ?? data.errorDetails ?? axiosError.message),
  );
  logger.error('Cloudbeds API error response', {
    endpoint,
    status: response.status,
    message: upstream,
    errorCode: data.errorCode,
  });
  return new CloudbedsAPIError(
    `Cloudbeds ${endpoint} failed: ${upstream}`,
    response.status,
  );
}

function unexpected(
  endpoint: string,
  what: string,
  response: { status: number },
): CloudbedsAPIError {
  return new CloudbedsAPIError(
    `Cloudbeds ${endpoint} answered unexpectedly: ${what}`,
    response.status,
  );
}

/** A fiscal document's ids, kind and status, or null without an id. */
function fiscalDocument(value: unknown): CloudbedsFiscalDocument | null {
  const row = asRecord(value);
  const id =
    typeof row.id === 'number' || typeof row.id === 'string'
      ? String(row.id).trim()
      : '';
  if (!id) return null;
  return {
    id,
    kind: optionalString(row.kind),
    status: optionalString(row.status),
    sourceIdentifier: optionalString(row.sourceIdentifier),
    createdAt: optionalString(row.createdAt),
  };
}

/** A Cloudbeds id (guest id, internal reservation id) as the whole number these APIs take; null if it isn't one. */
export function cloudbedsIntegerId(value: unknown): number | null {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !/^\d+$/.test(text.trim())) return null;
  const number = Number(text.trim());
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function optionalString(value: unknown): string | undefined {
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

function pick(
  data: Record<string, unknown>,
  keys: string[],
): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of keys) {
    if (data[key] !== undefined) picked[key] = data[key];
  }
  return picked;
}
