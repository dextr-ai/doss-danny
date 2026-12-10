/* global afterEach, beforeEach, describe, expect, it, jest */
import { CloudbedsIntegrationDisabledError } from '@/cloudbeds/errors';
import {
  CloudbedsGuestInvoiceService,
  latestSendableInvoice,
} from '@/cloudbeds/services/guestInvoiceService';
import { CloudbedsFiscalDocument } from '@/cloudbeds/types';
import { Hotel } from '@/models/Hotel';
import {
  FAKE_CREATED_INVOICE_ID,
  FAKE_INVOICE_ID,
  FAKE_SOURCE_ID,
  fakeCloudbedsFiscalClient,
  FakeCloudbedsFiscalClient,
  FakeCloudbedsFiscalClientOptions,
  fakeInvoice,
} from '@/test/stubs/FakeCloudbedsFiscalClient';
import logger from '@/utils/logger';

const HOTEL = { id: 'hotel-1850', business_id: '316912' } as Hotel;
const CTX = {
  propertyID: '316912',
  apiToken: 'cbat_test',
  hotelId: HOTEL.id,
};
const RESERVATION_ID = '4156979090959';
const EMAIL = 'ada.lovelace@laura2.com';
const REQUEST = {
  reservationId: RESERVATION_ID,
  mainGuestId: '901',
  email: EMAIL,
};
const LOG_CONTEXT = { hotelId: HOTEL.id, reservationId: RESERVATION_ID };

function invoice(
  overrides: Partial<CloudbedsFiscalDocument> = {},
): CloudbedsFiscalDocument {
  return fakeInvoice(RESERVATION_ID, overrides);
}

describe('CloudbedsGuestInvoiceService', () => {
  let client: FakeCloudbedsFiscalClient;
  let credentials: jest.Mock;
  let service: CloudbedsGuestInvoiceService;
  let error: jest.SpyInstance;
  let info: jest.SpyInstance;

  /** A service over a fake Cloudbeds that answers as `options` say (default: the stay has its invoice). */
  function cloudbeds(options: FakeCloudbedsFiscalClientOptions = {}): void {
    client = fakeCloudbedsFiscalClient(options);
    service = new CloudbedsGuestInvoiceService(client, credentials);
  }

  beforeEach(() => {
    credentials = jest.fn().mockResolvedValue(CTX);
    cloudbeds();
    error = jest.spyOn(logger, 'error').mockImplementation(() => logger);
    info = jest.spyOn(logger, 'info').mockImplementation(() => logger);
  });

  afterEach(() => {
    error.mockRestore();
    info.mockRestore();
  });

  const send = () => service.sendInvoice(HOTEL, REQUEST, LOG_CONTEXT);

  it("emails the stay's existing invoice to the reservation's email only", async () => {
    await expect(send()).resolves.toEqual({
      success: true,
      invoice: 'existing',
      documentId: FAKE_INVOICE_ID,
    });
    expect(client.getReservationFiscalDocuments).toHaveBeenCalledWith(
      RESERVATION_ID,
      CTX,
      { timeoutMs: 5000 },
    );
    expect(client.emailFiscalDocument).toHaveBeenCalledWith(
      FAKE_INVOICE_ID,
      [EMAIL],
      CTX,
      { timeoutMs: 10000 },
    );
    expect(client.createReservationInvoice).not.toHaveBeenCalled();
  });

  it("creates an invoice for the main guest when the stay has none, and has Cloudbeds email it to the reservation's email", async () => {
    cloudbeds({
      documents: [
        invoice({ id: '1', kind: 'RECEIPT' }),
        invoice({ id: '2', status: 'VOIDED' }),
      ],
    });

    await expect(send()).resolves.toEqual({
      success: true,
      invoice: 'created',
      documentId: FAKE_CREATED_INVOICE_ID,
    });
    expect(client.getReservationSourceId).toHaveBeenCalledWith(
      RESERVATION_ID,
      CTX,
      { timeoutMs: 5000 },
    );
    expect(client.createReservationInvoice).toHaveBeenCalledWith(
      {
        sourceId: FAKE_SOURCE_ID,
        sourceKind: 'RESERVATION',
        recipient: { type: 'GUEST', id: 901 },
        emails: [EMAIL],
      },
      CTX,
      { timeoutMs: 10000 },
    );
    expect(client.emailFiscalDocument).not.toHaveBeenCalled();
  });

  it('answers nothing_to_invoice, creating nothing, when the stay has no transactions', async () => {
    cloudbeds({ documents: [], sourceId: null });

    await expect(send()).resolves.toEqual({
      success: false,
      reason: 'nothing_to_invoice',
    });
    expect(client.createReservationInvoice).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the credentials',
      () =>
        credentials.mockRejectedValue(
          new CloudbedsIntegrationDisabledError('disabled'),
        ),
    ],
    [
      'the documents',
      () =>
        cloudbeds({
          failing: {
            getReservationFiscalDocuments:
              'Cloudbeds getFiscalDocuments failed',
          },
        }),
    ],
    [
      'the transactions',
      () =>
        cloudbeds({
          documents: [],
          failing: { getReservationSourceId: 'answered unexpectedly' },
        }),
    ],
  ])(
    'answers invoice_lookup_failed, sending nothing, when %s cannot be read',
    async (_case, arrange) => {
      arrange();

      await expect(send()).resolves.toEqual({
        success: false,
        reason: 'invoice_lookup_failed',
      });
      expect(client.emailFiscalDocument).not.toHaveBeenCalled();
      expect(client.createReservationInvoice).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalled();
    },
  );

  it("answers invoice_send_failed, never success, when Cloudbeds doesn't confirm the email", async () => {
    cloudbeds({
      failing: { emailFiscalDocument: `Cloudbeds refused ${EMAIL}` },
    });

    await expect(send()).resolves.toEqual({
      success: false,
      reason: 'invoice_send_failed',
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain(EMAIL);
  });

  it("answers invoice_send_failed when Cloudbeds doesn't confirm the create, and never tries again", async () => {
    cloudbeds({
      documents: [],
      failing: {
        createReservationInvoice: 'Network error connecting to Cloudbeds',
      },
    });

    await expect(send()).resolves.toEqual({
      success: false,
      reason: 'invoice_send_failed',
    });
    expect(client.createReservationInvoice).toHaveBeenCalledTimes(1);
  });

  it.each(['FAILED', 'FAILED_INTEGRATION', 'REJECTED', 'CORRECTION_NEEDED'])(
    'answers invoice_send_failed when Cloudbeds creates the invoice as %s',
    async (status) => {
      cloudbeds({ documents: [], created: { status } });

      await expect(send()).resolves.toEqual({
        success: false,
        reason: 'invoice_send_failed',
      });
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining(
          "created the invoice in a state that won't be sent",
        ),
        expect.objectContaining({
          documentId: FAKE_CREATED_INVOICE_ID,
          documentStatus: status,
        }),
      );
    },
  );

  it.each(['REQUESTED', 'PENDING_INTEGRATION', 'OPEN'])(
    'answers success when Cloudbeds creates the invoice as %s, which it emails once ready',
    async (status) => {
      cloudbeds({ documents: [], created: { status } });

      await expect(send()).resolves.toMatchObject({
        success: true,
        invoice: 'created',
      });
    },
  );

  it.each([undefined, '', 'abc'])(
    "makes no invoice when the main guest's id is %p",
    async (mainGuestId) => {
      cloudbeds({ documents: [] });

      await expect(
        service.sendInvoice(HOTEL, { ...REQUEST, mainGuestId }, LOG_CONTEXT),
      ).resolves.toEqual({ success: false, reason: 'invoice_send_failed' });
      expect(client.createReservationInvoice).not.toHaveBeenCalled();
    },
  );

  it('logs ids, never the address', async () => {
    await send();

    expect(JSON.stringify([info.mock.calls, error.mock.calls])).not.toContain(
      EMAIL,
    );
  });
});

describe('latestSendableInvoice', () => {
  it('is the newest invoice that was not voided, cancelled or failed', () => {
    expect(
      latestSendableInvoice([
        invoice({ id: 'old', createdAt: '2026-11-01T10:00:00Z' }),
        invoice({
          id: 'voided',
          status: 'VOIDED',
          createdAt: '2026-11-12T10:00:00Z',
        }),
        invoice({
          id: 'receipt',
          kind: 'RECEIPT',
          createdAt: '2026-11-13T10:00:00Z',
        }),
        invoice({
          id: 'new',
          status: 'OPEN',
          createdAt: '2026-11-11T10:00:00Z',
        }),
      ])?.id,
    ).toBe('new');
  });

  it.each([
    'VOIDED',
    'CANCELED',
    'VOID_REQUESTED',
    'CANCEL_REQUESTED',
    'FAILED',
    'FAILED_INTEGRATION',
    'REJECTED',
    'CORRECTION_NEEDED',
  ])('skips an invoice that is %s', (status) => {
    expect(latestSendableInvoice([invoice({ status })])).toBeNull();
  });

  it.each(['RECEIPT', 'PRO_FORMA_INVOICE', 'CREDIT_NOTE'])(
    'never sends a %s as the invoice',
    (kind) => {
      expect(latestSendableInvoice([invoice({ kind })])).toBeNull();
    },
  );
});
