/* global jest */
import type { CloudbedsClient } from '../../cloudbeds/client/CloudbedsClient';
import { CloudbedsAPIError } from '../../cloudbeds/errors';
import { CloudbedsFiscalDocument } from '../../cloudbeds/types';

type FiscalMethod =
  | 'getReservationFiscalDocuments'
  | 'emailFiscalDocument'
  | 'getReservationSourceId'
  | 'createReservationInvoice';

export type FakeCloudbedsFiscalClient = Pick<CloudbedsClient, FiscalMethod> & {
  [method in FiscalMethod]: jest.Mock;
};

/** The id of the stay's invoice the fake lists by default. */
export const FAKE_INVOICE_ID = '880001';
/** The id the fake gives an invoice it creates. */
export const FAKE_CREATED_INVOICE_ID = '880003';
/** Cloudbeds' internal reservation id the fake finds by default. */
export const FAKE_SOURCE_ID = 191112639;

/** A paid invoice of `reservationId`, as `getReservationFiscalDocuments` returns it. */
export function fakeInvoice(
  reservationId: string,
  overrides: Partial<CloudbedsFiscalDocument> = {},
): CloudbedsFiscalDocument {
  return {
    id: FAKE_INVOICE_ID,
    kind: 'INVOICE',
    status: 'PAID',
    sourceIdentifier: reservationId,
    createdAt: '2026-11-17T16:00:00Z',
    ...overrides,
  };
}

export interface FakeCloudbedsFiscalClientOptions {
  /**
   * The documents listed for any reservation asked about. Default: one paid
   * invoice of that reservation ({@link fakeInvoice}); `[]` for a stay
   * without an invoice.
   */
  documents?: CloudbedsFiscalDocument[];
  /** Cloudbeds' internal reservation id; null for a stay without transactions. Default {@link FAKE_SOURCE_ID}. */
  sourceId?: number | null;
  /** What a create answers. Default: a completed invoice {@link FAKE_CREATED_INVOICE_ID}. */
  created?: Partial<CloudbedsFiscalDocument>;
  /** Calls that fail every time, with a `CloudbedsAPIError` carrying this message (status 500). */
  failing?: Partial<Record<FiscalMethod, string>>;
}

/**
 * The fiscal-document calls of `CloudbedsClient` (what
 * `CloudbedsGuestInvoiceService` uses), answering like Cloudbeds for one
 * property. Each method is a `jest.Mock`, so a test can still change one
 * answer (`mockRejectedValueOnce`) or read the calls.
 */
export function fakeCloudbedsFiscalClient(
  options: FakeCloudbedsFiscalClientOptions = {},
): FakeCloudbedsFiscalClient {
  const answer =
    <T>(method: FiscalMethod, value: () => T) =>
    async (): Promise<T> => {
      const failure = options.failing?.[method];
      if (failure !== undefined) throw new CloudbedsAPIError(failure, 500);
      return value();
    };
  return {
    getReservationFiscalDocuments: jest.fn((reservationId: string) =>
      answer(
        'getReservationFiscalDocuments',
        () => options.documents ?? [fakeInvoice(reservationId)],
      )(),
    ),
    emailFiscalDocument: jest.fn(
      answer('emailFiscalDocument', () => undefined),
    ),
    getReservationSourceId: jest.fn(
      answer('getReservationSourceId', () =>
        options.sourceId === undefined ? FAKE_SOURCE_ID : options.sourceId,
      ),
    ),
    createReservationInvoice: jest.fn(
      answer('createReservationInvoice', () => ({
        id: FAKE_CREATED_INVOICE_ID,
        kind: 'INVOICE',
        status: 'COMPLETED',
        ...options.created,
      })),
    ),
  } as FakeCloudbedsFiscalClient;
}
