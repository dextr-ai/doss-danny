import { Hotel as HotelDto } from '../../dtos/Hotel';
import { Hotel } from '../../models/Hotel';
import logger from '../../utils/logger';
import { maskEmailAddresses } from '../../utils/maskContact';
import cloudbedsClient, { CloudbedsClient } from '../client/CloudbedsClient';
import {
  CloudbedsFiscalCallContext,
  cloudbedsIntegerId,
} from '../client/fiscalDocuments';
import { CloudbedsFiscalDocument } from '../types';
import {
  CloudbedsCredentials,
  resolveCloudbedsCredentials,
} from './cloudbedsCredentials';

const SOURCE = 'CloudbedsGuestInvoiceService';

/** Each read must answer within this: the guest is waiting on the call. */
const INVOICE_LOOKUP_TIMEOUT_MS = 5 * 1000;
/** The email or create call must answer within this. */
const INVOICE_WRITE_TIMEOUT_MS = 10 * 1000;

/**
 * Cloudbeds `FiscalDocumentStatus` values of an invoice that isn't a valid
 * issued invoice, so it is never emailed, and a create answered with one of
 * them is a failed creation:
 * - withdrawn: `VOIDED`, `CANCELED`, and on their way there,
 *   `VOID_REQUESTED`, `CANCEL_REQUESTED`;
 * - not issued: `FAILED`; and where a tax authority's integration checks
 *   invoices, `FAILED_INTEGRATION`, `REJECTED` and `CORRECTION_NEEDED` (it
 *   didn't accept the document, which staff must correct and issue again).
 *
 * The integration statuses don't arise without such an integration (the US
 * properties have none: `GET /fiscal-documents/rules` returns `[]`).
 * `REQUESTED`, `OPEN` and `PENDING_INTEGRATION` are still being issued and
 * count as sendable: Cloudbeds emails a new invoice once it is ready.
 */
const UNSENDABLE_INVOICE_STATUSES = new Set([
  'VOIDED',
  'CANCELED',
  'VOID_REQUESTED',
  'CANCEL_REQUESTED',
  'FAILED',
  'FAILED_INTEGRATION',
  'REJECTED',
  'CORRECTION_NEEDED',
]);

export enum CloudbedsGuestInvoiceFailureReason {
  /** The stay has no invoice, and Cloudbeds holds no transactions to make one from. */
  NOTHING_TO_INVOICE = 'nothing_to_invoice',
  /** Cloudbeds couldn't be read, or answered unexpectedly or too late: nothing was sent. */
  INVOICE_LOOKUP_FAILED = 'invoice_lookup_failed',
  /**
   * Cloudbeds refused the email or create call, or didn't answer it in
   * time, or no invoice could be made (no main guest id): the invoice may
   * not have been sent.
   */
  INVOICE_SEND_FAILED = 'invoice_send_failed',
}

export type CloudbedsGuestInvoiceResult =
  | { success: true; invoice: 'existing' | 'created'; documentId: string }
  | { success: false; reason: CloudbedsGuestInvoiceFailureReason };

export interface CloudbedsGuestInvoiceRequest {
  /** The Cloudbeds reservation id. */
  reservationId: string;
  /** The main guest's Cloudbeds guest id: the recipient of an invoice that is created. */
  mainGuestId: string | undefined;
  /** The only address the invoice goes to: the reservation's own email. */
  email: string;
}

/** Ids, counts and reasons only, never a guest name or email address. */
type LogContext = Record<string, unknown>;

/**
 * The newest invoice of the stay that can still be sent: kind `INVOICE`, not
 * withdrawn or failed ({@link UNSENDABLE_INVOICE_STATUSES}); null when there
 * is none. Receipts and pro-forma invoices don't count.
 */
export function latestSendableInvoice(
  documents: CloudbedsFiscalDocument[],
): CloudbedsFiscalDocument | null {
  const sendable = documents.filter(
    (document) =>
      document.kind?.toUpperCase() === 'INVOICE' &&
      !UNSENDABLE_INVOICE_STATUSES.has(document.status?.toUpperCase() ?? ''),
  );
  const createdAt = (document: CloudbedsFiscalDocument) =>
    Date.parse(document.createdAt ?? '') || 0;
  return (
    sendable.sort((left, right) => createdAt(right) - createdAt(left))[0] ??
    null
  );
}

/**
 * Emails a stay's Cloudbeds invoice: the newest sendable one
 * ({@link latestSendableInvoice}) through Cloudbeds' email action, or, when
 * the stay has none, a new invoice of all its not-yet-invoiced transactions,
 * addressed to the main guest, that Cloudbeds emails once it is ready.
 *
 * Only `request.email` is ever sent to; the caller decides it. Success means
 * Cloudbeds answered the email or create call with a 2xx. The create is
 * never retried: a retry could make a second invoice. Logs carry ids and
 * reasons only.
 */
export class CloudbedsGuestInvoiceService {
  constructor(
    private readonly client: Pick<
      CloudbedsClient,
      | 'getReservationFiscalDocuments'
      | 'emailFiscalDocument'
      | 'getReservationSourceId'
      | 'createReservationInvoice'
    > = cloudbedsClient,
    private readonly credentials: (
      hotel: Hotel,
    ) => Promise<CloudbedsCredentials> = (hotel) =>
      resolveCloudbedsCredentials(hotel as unknown as HotelDto),
  ) {}

  async sendInvoice(
    hotel: Hotel,
    request: CloudbedsGuestInvoiceRequest,
    context: LogContext,
  ): Promise<CloudbedsGuestInvoiceResult> {
    const { reservationId, email } = request;
    let ctx: CloudbedsFiscalCallContext;
    let existing: CloudbedsFiscalDocument | null;
    try {
      const { propertyID, apiToken, hotelId } = await this.credentials(hotel);
      ctx = { propertyID, apiToken, hotelId };
      existing = latestSendableInvoice(
        await this.client.getReservationFiscalDocuments(reservationId, ctx, {
          timeoutMs: INVOICE_LOOKUP_TIMEOUT_MS,
        }),
      );
    } catch (error) {
      return this.lookupFailed(
        "could not read the stay's fiscal documents",
        context,
        error,
      );
    }

    if (existing) {
      const documentContext = {
        ...context,
        documentId: existing.id,
        documentStatus: existing.status,
      };
      try {
        await this.client.emailFiscalDocument(existing.id, [email], ctx, {
          timeoutMs: INVOICE_WRITE_TIMEOUT_MS,
        });
      } catch (error) {
        return this.sendFailed(
          'did not confirm emailing the invoice; it may or may not have gone',
          documentContext,
          error,
        );
      }
      return { success: true, invoice: 'existing', documentId: existing.id };
    }

    const guestId = cloudbedsIntegerId(request.mainGuestId);
    if (guestId === null) {
      return this.sendFailed(
        "can't make an invoice: the stay's main guest has no Cloudbeds guest id",
        context,
      );
    }
    let sourceId: number | null;
    try {
      sourceId = await this.client.getReservationSourceId(reservationId, ctx, {
        timeoutMs: INVOICE_LOOKUP_TIMEOUT_MS,
      });
    } catch (error) {
      return this.lookupFailed(
        "could not read the stay's transactions",
        context,
        error,
      );
    }
    if (sourceId === null) {
      logger.info(
        `${SOURCE}: the stay has no invoice and no transactions to make one from`,
        context,
      );
      return {
        success: false,
        reason: CloudbedsGuestInvoiceFailureReason.NOTHING_TO_INVOICE,
      };
    }

    let created: CloudbedsFiscalDocument;
    try {
      // Once only: a retry could make a second invoice.
      created = await this.client.createReservationInvoice(
        {
          sourceId,
          sourceKind: 'RESERVATION',
          recipient: { type: 'GUEST', id: guestId },
          emails: [email],
        },
        ctx,
        { timeoutMs: INVOICE_WRITE_TIMEOUT_MS },
      );
    } catch (error) {
      return this.sendFailed(
        'did not confirm creating the invoice; it may or may not exist, so it is not retried',
        { ...context, sourceId },
        error,
      );
    }
    if (UNSENDABLE_INVOICE_STATUSES.has(created.status?.toUpperCase() ?? '')) {
      return this.sendFailed(
        "created the invoice in a state that won't be sent",
        {
          ...context,
          documentId: created.id,
          documentStatus: created.status,
        },
      );
    }
    return { success: true, invoice: 'created', documentId: created.id };
  }

  /** `invoice_send_failed`, logged as `Cloudbeds <what>`. */
  private sendFailed(
    what: string,
    context: LogContext,
    error?: unknown,
  ): CloudbedsGuestInvoiceResult {
    logger.error(`${SOURCE}: Cloudbeds ${what}`, {
      ...context,
      ...(error !== undefined && { error: errorMessage(error) }),
    });
    return {
      success: false,
      reason: CloudbedsGuestInvoiceFailureReason.INVOICE_SEND_FAILED,
    };
  }

  private lookupFailed(
    what: string,
    context: LogContext,
    error: unknown,
  ): CloudbedsGuestInvoiceResult {
    logger.error(`${SOURCE}: ${what}, so no invoice was sent`, {
      ...context,
      error: errorMessage(error),
    });
    return {
      success: false,
      reason: CloudbedsGuestInvoiceFailureReason.INVOICE_LOOKUP_FAILED,
    };
  }
}

/** Cloudbeds' message can quote an address. */
function errorMessage(error: unknown): string {
  return maskEmailAddresses(
    error instanceof Error ? error.message : String(error),
  );
}

export const cloudbedsGuestInvoiceService = new CloudbedsGuestInvoiceService();
