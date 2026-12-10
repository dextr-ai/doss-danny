/**
 * The parts of Cloudbeds' fiscal-document API (`/fiscal-document/v1/...`)
 * and accounting transactions search (`/accounting/v1.0/transactions`) that
 * Daisy reads, for emailing a stay's invoice. Both are on the API host's
 * root, not under `/api/v1.3`, and need the `X-Property-ID` header (see
 * "Fiscal document service API" and "Accounting API" in Cloudbeds'
 * developer reference).
 */

/** A fiscal document as Daisy keeps it: ids, kind and status, never its recipients. */
export interface CloudbedsFiscalDocument {
  id: string;
  /** `INVOICE`, `RECEIPT`, `PRO_FORMA_INVOICE`, `CREDIT_NOTE`, ... */
  kind?: string;
  /** `COMPLETED`, `PAID`, `OPEN`, `VOIDED`, `CANCELED`, `FAILED`, `REQUESTED`, ... */
  status?: string;
  /** For `sourceKind: RESERVATION`, the Cloudbeds reservation id. */
  sourceIdentifier?: string;
  createdAt?: string;
}

/** `GET /fiscal-document/v1/fiscal-documents` (one page). */
export interface CloudbedsFiscalDocumentsPage {
  fiscalDocuments?: unknown[];
  nextPageToken?: string | null;
}

/**
 * `POST /fiscal-document/v1/fiscal-documents/invoice`: an invoice of every
 * not-yet-invoiced transaction of the stay (no `includeTransactionIds`),
 * which Cloudbeds emails to `emails` once it is ready.
 */
export interface CloudbedsCreateInvoiceRequest {
  /** Cloudbeds' internal reservation id (an accounting transaction's `sourceId`), not the reservation id. */
  sourceId: number;
  sourceKind: 'RESERVATION';
  /** The main guest's Cloudbeds guest id. */
  recipient: { type: 'GUEST'; id: number };
  emails: string[];
}

/** `POST /accounting/v1.0/transactions` (one page). */
export interface CloudbedsAccountingTransactionsPage {
  transactions?: {
    id?: string;
    sourceId?: string | number;
    sourceKind?: string;
    sourceIdentifier?: string;
  }[];
  nextPageToken?: string | null;
}
