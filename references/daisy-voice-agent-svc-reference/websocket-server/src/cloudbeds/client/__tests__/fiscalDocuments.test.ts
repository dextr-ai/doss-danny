/* global afterEach, beforeEach, describe, expect, it, jest */
import {
  cloudbedsApiOrigin,
  createReservationInvoice,
  emailFiscalDocument,
  fetchReservationFiscalDocuments,
  fetchReservationSourceId,
  summarizeFiscalApiBody,
} from '@/cloudbeds/client/fiscalDocuments';
import { CloudbedsAPIError } from '@/cloudbeds/errors';
import * as kpiLogger from '@/utils/kpiLogger';
import { KpiStat } from '@/utils/kpiLogger';
import logger from '@/utils/logger';

const RESERVATION_ID = '4156979090959';
const GUEST_EMAIL = 'ada.lovelace@laura2.com';
const CTX = {
  apiToken: 'cbat_test',
  propertyID: '316912',
  hotelId: 'hotel-1850',
};
const HEADERS = {
  Authorization: 'Bearer cbat_test',
  'X-Property-ID': '316912',
};

function document(overrides: Record<string, unknown> = {}) {
  return {
    id: '880001',
    kind: 'INVOICE',
    status: 'PAID',
    sourceId: '191112639',
    sourceKind: 'RESERVATION',
    sourceIdentifier: RESERVATION_ID,
    createdAt: '2026-11-10T15:00:00Z',
    recipients: [{ firstName: 'Ada', email: GUEST_EMAIL }],
    ...overrides,
  };
}

describe('Cloudbeds fiscal-document client', () => {
  const http = { get: jest.fn(), post: jest.fn() };
  let kpi: jest.SpyInstance;
  let info: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    http.get.mockReset();
    http.post.mockReset();
    kpi = jest.spyOn(kpiLogger, 'logKpi').mockImplementation(() => undefined);
    info = jest.spyOn(logger, 'info').mockImplementation(() => logger);
    error = jest.spyOn(logger, 'error').mockImplementation(() => logger);
  });

  afterEach(() => {
    kpi.mockRestore();
    info.mockRestore();
    error.mockRestore();
  });

  function stats(): string[] {
    return kpi.mock.calls.map(([args]) => args.stat);
  }

  describe('fetchReservationFiscalDocuments', () => {
    it("asks for the reservation's documents with the property header, and keeps no recipients", async () => {
      http.get.mockResolvedValue({
        status: 200,
        data: { fiscalDocuments: [document()], nextPageToken: null },
      });

      const documents = await fetchReservationFiscalDocuments(
        http,
        RESERVATION_ID,
        CTX,
        { timeoutMs: 5000 },
      );

      expect(http.get).toHaveBeenCalledWith(
        '/fiscal-document/v1/fiscal-documents',
        {
          params: {
            sourceKind: 'RESERVATION',
            sourceIdentifiers: RESERVATION_ID,
            limit: 100,
          },
          headers: HEADERS,
          timeout: 5000,
        },
      );
      expect(documents).toEqual([
        {
          id: '880001',
          kind: 'INVOICE',
          status: 'PAID',
          sourceIdentifier: RESERVATION_ID,
          createdAt: '2026-11-10T15:00:00Z',
        },
      ]);
      expect(stats()).toEqual([KpiStat.CloudbedsApiGetFiscalDocuments]);
    });

    it('follows nextPageToken, counting each page request', async () => {
      http.get
        .mockResolvedValueOnce({
          status: 200,
          data: { fiscalDocuments: [document()], nextPageToken: 'page-2' },
        })
        .mockResolvedValueOnce({
          status: 200,
          data: { fiscalDocuments: [document({ id: '880002' })] },
        });

      const documents = await fetchReservationFiscalDocuments(
        http,
        RESERVATION_ID,
        CTX,
      );

      expect(documents.map((d) => d.id)).toEqual(['880001', '880002']);
      expect(http.get.mock.calls[0][1].params).not.toHaveProperty('pageToken');
      expect(http.get.mock.calls[1][1].params).toMatchObject({
        pageToken: 'page-2',
      });
      expect(stats()).toEqual([
        KpiStat.CloudbedsApiGetFiscalDocuments,
        KpiStat.CloudbedsApiGetFiscalDocuments,
      ]);
    });

    it('counts a later page that fails as an error, after the page that worked, and returns nothing', async () => {
      http.get
        .mockResolvedValueOnce({
          status: 200,
          data: { fiscalDocuments: [document()], nextPageToken: 'page-2' },
        })
        .mockRejectedValueOnce({
          response: { status: 503, data: { message: 'Unavailable' } },
          message: 'Request failed with status code 503',
        });

      await expect(
        fetchReservationFiscalDocuments(http, RESERVATION_ID, CTX),
      ).rejects.toMatchObject({ statusCode: 503 });
      expect(stats()).toEqual([
        KpiStat.CloudbedsApiGetFiscalDocuments,
        KpiStat.CloudbedsApiGetFiscalDocumentsError,
      ]);
    });

    it('fails rather than guess when there are more than 3 pages, as a missed invoice would make a second one', async () => {
      http.get.mockResolvedValue({
        status: 200,
        data: { fiscalDocuments: [document()], nextPageToken: 'more' },
      });

      await expect(
        fetchReservationFiscalDocuments(http, RESERVATION_ID, CTX),
      ).rejects.toBeInstanceOf(CloudbedsAPIError);
      expect(http.get).toHaveBeenCalledTimes(3);
      expect(stats()).toEqual([
        KpiStat.CloudbedsApiGetFiscalDocuments,
        KpiStat.CloudbedsApiGetFiscalDocuments,
        KpiStat.CloudbedsApiGetFiscalDocuments,
      ]);
      expect(error).toHaveBeenCalledWith(
        'Cloudbeds fiscal documents not read in full',
        expect.objectContaining({ reservationId: RESERVATION_ID, pages: 3 }),
      );
    });

    it.each([
      ['no list', { nextPageToken: null }],
      [
        'a document of another reservation',
        { fiscalDocuments: [document({ sourceIdentifier: '999' })] },
      ],
      [
        'a document without its reservation',
        { fiscalDocuments: [document({ sourceIdentifier: undefined })] },
      ],
      ['a document without an id', { fiscalDocuments: [document({ id: '' })] }],
    ])('throws on an answer with %s', async (_case, data) => {
      http.get.mockResolvedValue({ status: 200, data });

      await expect(
        fetchReservationFiscalDocuments(http, RESERVATION_ID, CTX),
      ).rejects.toThrow(/answered unexpectedly/);
    });

    it("throws CloudbedsAPIError on an HTTP error, with any address in Cloudbeds' message masked", async () => {
      http.get.mockRejectedValue({
        response: {
          status: 400,
          data: { message: `bad filter for ${GUEST_EMAIL}`, errorCode: 'X' },
        },
        message: 'Request failed with status code 400',
      });

      const failure = fetchReservationFiscalDocuments(
        http,
        RESERVATION_ID,
        CTX,
      );

      await expect(failure).rejects.toThrow(
        new CloudbedsAPIError(
          'Cloudbeds getFiscalDocuments failed: bad filter for a•••@laura2.com',
        ),
      );
      await expect(failure).rejects.toMatchObject({ statusCode: 400 });
      expect(JSON.stringify(error.mock.calls)).not.toContain(GUEST_EMAIL);
    });
  });

  describe('emailFiscalDocument', () => {
    it('posts the addresses to the document’s email action', async () => {
      http.post.mockResolvedValue({ status: 200, data: {} });

      await emailFiscalDocument(http, '880001', [GUEST_EMAIL], CTX, {
        timeoutMs: 10000,
      });

      expect(http.post).toHaveBeenCalledWith(
        '/fiscal-document/v1/fiscal-documents/880001/email',
        { emails: [GUEST_EMAIL] },
        { headers: HEADERS, timeout: 10000 },
      );
      expect(stats()).toEqual([KpiStat.CloudbedsApiEmailFiscalDocument]);
    });

    it('throws when Cloudbeds refuses, and counts the error', async () => {
      http.post.mockRejectedValue({
        response: { status: 403, data: { message: 'Forbidden' } },
        message: 'Request failed with status code 403',
      });

      await expect(
        emailFiscalDocument(http, '880001', [GUEST_EMAIL], CTX),
      ).rejects.toMatchObject({ statusCode: 403 });
      expect(stats()).toEqual([KpiStat.CloudbedsApiEmailFiscalDocumentError]);
    });

    it('throws a network error (a timeout) as a 500', async () => {
      http.post.mockRejectedValue(
        Object.assign(new Error('timeout of 10000ms exceeded'), {
          code: 'ECONNABORTED',
        }),
      );

      await expect(
        emailFiscalDocument(http, '880001', [GUEST_EMAIL], CTX),
      ).rejects.toMatchObject({ statusCode: 500 });
    });
  });

  describe('fetchReservationSourceId', () => {
    it("finds Cloudbeds' internal reservation id from the stay's first transaction", async () => {
      http.post.mockResolvedValue({
        status: 200,
        data: {
          transactions: [
            {
              id: '77',
              sourceId: '191112639',
              sourceKind: 'RESERVATION',
              sourceIdentifier: RESERVATION_ID,
              description: 'Room rate',
            },
          ],
        },
      });

      await expect(
        fetchReservationSourceId(http, RESERVATION_ID, CTX, {
          timeoutMs: 5000,
        }),
      ).resolves.toBe(191112639);
      expect(http.post).toHaveBeenCalledWith(
        '/accounting/v1.0/transactions',
        {
          filters: {
            and: [
              {
                field: 'source_identifier',
                operator: 'equals',
                value: RESERVATION_ID,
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
        { headers: HEADERS, timeout: 5000 },
      );
      expect(stats()).toEqual([KpiStat.CloudbedsApiGetAccountingTransactions]);
    });

    it('answers null when the stay has no transactions', async () => {
      http.post.mockResolvedValue({ status: 200, data: { transactions: [] } });

      await expect(
        fetchReservationSourceId(http, RESERVATION_ID, CTX),
      ).resolves.toBeNull();
    });

    it.each([
      ['no list', {}],
      ['no sourceId', { transactions: [{ sourceIdentifier: RESERVATION_ID }] }],
      [
        'a sourceId that is not a whole number',
        {
          transactions: [{ sourceId: '12a', sourceIdentifier: RESERVATION_ID }],
        },
      ],
      [
        'a transaction of another reservation',
        { transactions: [{ sourceId: '191112639', sourceIdentifier: '999' }] },
      ],
      [
        'a transaction of a group',
        {
          transactions: [
            {
              sourceId: '191112639',
              sourceKind: 'GROUP_PROFILE',
              sourceIdentifier: RESERVATION_ID,
            },
          ],
        },
      ],
    ])('throws on an answer with %s', async (_case, data) => {
      http.post.mockResolvedValue({ status: 200, data });

      await expect(
        fetchReservationSourceId(http, RESERVATION_ID, CTX),
      ).rejects.toThrow(/answered unexpectedly/);
      expect(stats()).toEqual([
        KpiStat.CloudbedsApiGetAccountingTransactionsError,
      ]);
    });
  });

  describe('createReservationInvoice', () => {
    const REQUEST = {
      sourceId: 191112639,
      sourceKind: 'RESERVATION' as const,
      recipient: { type: 'GUEST' as const, id: 901 },
      emails: [GUEST_EMAIL],
    };

    it('posts the invoice for the stay and its main guest, to be emailed, and returns the new document', async () => {
      http.post.mockResolvedValue({
        status: 200,
        data: { id: 880003, kind: 'INVOICE', status: 'COMPLETED' },
      });

      const created = await createReservationInvoice(http, REQUEST, CTX, {
        timeoutMs: 10000,
      });

      expect(http.post).toHaveBeenCalledWith(
        '/fiscal-document/v1/fiscal-documents/invoice',
        REQUEST,
        { headers: HEADERS, timeout: 10000 },
      );
      expect(created).toEqual({
        id: '880003',
        kind: 'INVOICE',
        status: 'COMPLETED',
      });
      expect(stats()).toEqual([KpiStat.CloudbedsApiCreateInvoice]);
    });

    it('throws on a 2xx without the new document id, and calls Cloudbeds once', async () => {
      http.post.mockResolvedValue({ status: 200, data: {} });

      await expect(
        createReservationInvoice(http, REQUEST, CTX),
      ).rejects.toBeInstanceOf(CloudbedsAPIError);
      expect(http.post).toHaveBeenCalledTimes(1);
      expect(stats()).toEqual([KpiStat.CloudbedsApiCreateInvoiceError]);
    });

    it('throws when Cloudbeds refuses, without retrying', async () => {
      http.post.mockRejectedValue({
        response: { status: 500, data: { message: 'Internal error' } },
        message: 'Request failed with status code 500',
      });

      await expect(
        createReservationInvoice(http, REQUEST, CTX),
      ).rejects.toMatchObject({ statusCode: 500 });
      expect(http.post).toHaveBeenCalledTimes(1);
    });
  });

  it('logs ids only, never the addresses', async () => {
    http.post.mockResolvedValue({ status: 200, data: {} });

    await emailFiscalDocument(http, '880001', [GUEST_EMAIL], CTX);

    expect(JSON.stringify(info.mock.calls)).not.toContain(GUEST_EMAIL);
  });
});

describe('cloudbedsApiOrigin', () => {
  it('is the host of the v1.3 base URL', () => {
    expect(cloudbedsApiOrigin('https://api.cloudbeds.com/api/v1.3')).toBe(
      'https://api.cloudbeds.com',
    );
  });

  it("is '' when the base URL isn't one", () => {
    expect(cloudbedsApiOrigin('')).toBe('');
  });
});

describe('summarizeFiscalApiBody', () => {
  it('masks the addresses of an email or create request', () => {
    expect(
      summarizeFiscalApiBody({
        sourceId: 191112639,
        sourceKind: 'RESERVATION',
        recipient: { type: 'GUEST', id: 901, name: 'Ada' },
        emails: [GUEST_EMAIL],
      }),
    ).toEqual({
      sourceId: 191112639,
      sourceKind: 'RESERVATION',
      recipient: { type: 'GUEST', id: 901 },
      emails: ['a•••@laura2.com'],
    });
  });

  it("keeps a document list's ids and statuses, not its recipients", () => {
    const logged = JSON.stringify(
      summarizeFiscalApiBody({ fiscalDocuments: [document()] }),
    );

    expect(logged).toContain('880001');
    expect(logged).toContain('PAID');
    expect(logged).not.toContain(GUEST_EMAIL);
    expect(logged).not.toContain('Ada');
  });

  it("keeps a transaction's source ids, not its description or amount", () => {
    expect(
      summarizeFiscalApiBody({
        transactions: [
          {
            id: '77',
            sourceId: '191112639',
            description: 'Ada Lovelace room charge',
            amount: 210,
          },
        ],
      }),
    ).toEqual({ transactions: [{ id: '77', sourceId: '191112639' }] });
  });

  it('logs nothing of a body that is not an object', () => {
    expect(summarizeFiscalApiBody('Ada Lovelace')).toBe(
      '[fiscal document body not logged]',
    );
  });
});
