/* global afterEach, beforeEach, describe, expect, it, jest */
import { CloudbedsAPIError } from '@/cloudbeds/errors';
import { CloudbedsGuestInvoiceService } from '@/cloudbeds/services/guestInvoiceService';
import { CloudbedsReservationService } from '@/cloudbeds/services/reservationService';
import { CloudbedsGetReservationResponseData } from '@/cloudbeds/types';
import { GuestVerificationPurpose } from '@/dtos/enum/GuestVerificationPurpose';
import { SessionType } from '@/dtos/enum/SessionType';
import { Hotel } from '@/models/Hotel';
import { HotelConfiguration } from '@/models/HotelConfiguration';
import { GuestVerificationRepository } from '@/repositories/GuestVerificationRepository';
import { ReservationRepository } from '@/repositories/ReservationRepository';
import { GuestVerificationService } from '@/services/doorLock/guestVerificationService';
import {
  INVOICE_SENDS_PER_HOUR,
  InvoiceDeliveryService,
} from '@/services/doorLock/invoiceDeliveryService';
import { SMSNotificationService } from '@/services/notification/smsNotificationService';
import { installPgMemTestContextWithoutHotel } from '@/test/db/createPgMemTestContext';
import {
  FAKE_INVOICE_ID,
  FAKE_SOURCE_ID,
  fakeCloudbedsFiscalClient,
  FakeCloudbedsFiscalClient,
  FakeCloudbedsFiscalClientOptions,
} from '@/test/stubs/FakeCloudbedsFiscalClient';
import { Country, PmsProvider } from '@/types/enums';
import {
  DoorLockSourceOfTruth,
  GuestVerificationMethod,
} from '@/types/hotelConfiguration';
import * as kpiLogger from '@/utils/kpiLogger';
import { KpiStat } from '@/utils/kpiLogger';
import logger from '@/utils/logger';

const HOTEL = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'The 1850 Hotel',
  business_id: '316912',
  assistant_phone_number: '+18284922299',
  sms_number: '+18284922299',
  country: Country.US,
  timezone: 'America/New_York',
  pms_provider: PmsProvider.CLOUDBEDS,
} as Hotel;
const CONFIGURATION = {
  hotel_id: HOTEL.id,
  door_lock_config: {
    source_of_truth: DoorLockSourceOfTruth.DAISY,
    guest_verification: GuestVerificationMethod.SMS_CODE,
  },
  twilio_configuration: { twilioAccountSid: 'AC', twilioAuthToken: 't' },
} as unknown as HotelConfiguration;
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_SESSION_ID = '33333333-3333-4333-8333-333333333333';
const VERIFICATION_ID = '44444444-4444-4444-8444-444444444444';
const RESERVATION_ID = '4156979090959';
const ADA_EMAIL = 'ada.lovelace@laura2.com';
const GRACE_EMAIL = 'grace.hopper@laura2.com';
const CTX = { propertyID: '316912', apiToken: 'cbat_test', hotelId: HOTEL.id };
/** Noon on Nov 18 in Boone. */
const NOW = new Date('2026-11-18T12:00:00-05:00');

/** Ada Lovelace (main guest) checked out yesterday; Grace Hopper (her own email) stayed too. */
function checkedOut(
  overrides: Partial<CloudbedsGetReservationResponseData> = {},
): CloudbedsGetReservationResponseData {
  return {
    reservationID: RESERVATION_ID,
    propertyID: HOTEL.business_id,
    status: 'checked_out',
    startDate: '2026-11-14',
    endDate: '2026-11-17',
    guestName: 'Ada Lovelace',
    guestEmail: ADA_EMAIL,
    guestList: {
      '900': {
        guestID: '900',
        guestFirstName: 'Grace',
        guestLastName: 'Hopper',
        guestEmail: GRACE_EMAIL,
        isMainGuest: false,
      },
      '901': {
        guestID: '901',
        guestFirstName: 'Ada',
        guestLastName: 'Lovelace',
        guestCellPhone: '828-555-0123',
        guestEmail: ADA_EMAIL,
        isMainGuest: true,
      },
    },
    ...overrides,
  };
}

describe('InvoiceDeliveryService', () => {
  let now: Date;
  let verifiedReservationId: jest.Mock;
  let getReservationByIdOrThrow: jest.Mock;
  let client: FakeCloudbedsFiscalClient;
  let service: InvoiceDeliveryService;
  let kpi: jest.SpyInstance;
  let logs: jest.SpyInstance[];

  /** The service over a fake Cloudbeds that answers as `options` say (default: each stay has its invoice). */
  function cloudbeds(options: FakeCloudbedsFiscalClientOptions = {}): void {
    client = fakeCloudbedsFiscalClient(options);
    service = new InvoiceDeliveryService(
      { verifiedReservationId },
      { getReservationByIdOrThrow } as unknown as Pick<
        CloudbedsReservationService,
        'getReservationByIdOrThrow'
      >,
      new CloudbedsGuestInvoiceService(client, async () => CTX),
      () => now,
    );
  }

  beforeEach(() => {
    now = NOW;
    verifiedReservationId = jest.fn().mockResolvedValue(RESERVATION_ID);
    // Each stay asked about is Ada's, checked out yesterday.
    getReservationByIdOrThrow = jest.fn(async (_hotel, id: string) =>
      checkedOut({ reservationID: id }),
    );
    cloudbeds();
    kpi = jest.spyOn(kpiLogger, 'logKpi').mockImplementation(() => undefined);
    logs = (['info', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(logger, level).mockImplementation(() => logger),
    );
  });

  afterEach(() => {
    kpi.mockRestore();
    logs.forEach((spy) => spy.mockRestore());
  });

  function send({
    hotel = HOTEL,
    configuration = CONFIGURATION,
    sessionId = SESSION_ID,
    sessionType = SessionType.CALL,
    requestedDestinationField,
  }: {
    hotel?: Hotel;
    configuration?: HotelConfiguration | null;
    sessionId?: string;
    sessionType?: string;
    requestedDestinationField?: string;
  } = {}) {
    return service.sendInvoice(hotel, configuration, {
      sessionId,
      sessionType,
      verificationId: VERIFICATION_ID,
      requestedDestinationField,
    });
  }

  function invoiceKpis(): string[] {
    return kpi.mock.calls
      .map(([args]) => args.stat)
      .filter((stat: string) => stat.startsWith('cloudbeds.guest_invoice'));
  }

  function everythingLogged(): string {
    return JSON.stringify(logs.map((spy) => spy.mock.calls));
  }

  function nothingSent(): void {
    expect(client.emailFiscalDocument).not.toHaveBeenCalled();
    expect(client.createReservationInvoice).not.toHaveBeenCalled();
  }

  describe('after a passed check for a checked-out stay', () => {
    it("emails the stay's invoice to the reservation's email only, and says where, masked", async () => {
      await expect(send()).resolves.toEqual({
        success: true,
        sent_to: 'a•••@laura2.com',
        invoice: 'existing',
      });
      expect(verifiedReservationId).toHaveBeenCalledWith(
        HOTEL.id,
        SESSION_ID,
        VERIFICATION_ID,
      );
      expect(client.emailFiscalDocument).toHaveBeenCalledWith(
        FAKE_INVOICE_ID,
        [ADA_EMAIL],
        CTX,
        expect.anything(),
      );
      expect(
        JSON.stringify(client.emailFiscalDocument.mock.calls),
      ).not.toContain(GRACE_EMAIL);
      expect(invoiceKpis()).toEqual([
        KpiStat.CloudbedsGuestInvoiceEmailedExisting,
      ]);
      expect(everythingLogged()).not.toContain(ADA_EMAIL);
    });

    it('creates the invoice for the main guest when the stay has none, and Cloudbeds emails it', async () => {
      cloudbeds({ documents: [] });

      await expect(send()).resolves.toEqual({
        success: true,
        sent_to: 'a•••@laura2.com',
        invoice: 'created',
      });
      expect(client.createReservationInvoice).toHaveBeenCalledWith(
        {
          sourceId: FAKE_SOURCE_ID,
          sourceKind: 'RESERVATION',
          recipient: { type: 'GUEST', id: 901 },
          emails: [ADA_EMAIL],
        },
        CTX,
        expect.anything(),
      );
      expect(invoiceKpis()).toEqual([KpiStat.CloudbedsGuestInvoiceCreated]);
    });
  });

  describe('refusals', () => {
    it('answers not_supported for a hotel not on Cloudbeds, reading nothing', async () => {
      await expect(
        send({
          hotel: { ...HOTEL, pms_provider: PmsProvider.HOSTAWAY } as Hotel,
          configuration: null,
        }),
      ).resolves.toEqual({ success: false, reason: 'not_supported' });
      expect(verifiedReservationId).not.toHaveBeenCalled();
      expect(invoiceKpis()).toEqual([KpiStat.CloudbedsGuestInvoiceRefused]);
    });

    it.each([
      ['no configuration', null, SessionType.CALL],
      [
        'no guest check',
        {
          ...CONFIGURATION,
          door_lock_config: { source_of_truth: DoorLockSourceOfTruth.DAISY },
        } as unknown as HotelConfiguration,
        SessionType.CALL,
      ],
      [
        'a text session the hotel does not list',
        CONFIGURATION,
        SessionType.SMS,
      ],
    ])(
      'answers not_enabled with %s',
      async (_case, configuration, sessionType) => {
        await expect(send({ configuration, sessionType })).resolves.toEqual({
          success: false,
          reason: 'not_enabled',
        });
        expect(verifiedReservationId).not.toHaveBeenCalled();
      },
    );

    it('refuses a request that names where the invoice goes, before reading anything', async () => {
      await expect(
        send({ requestedDestinationField: 'email' }),
      ).resolves.toEqual({ success: false, reason: 'destination_not_allowed' });
      expect(verifiedReservationId).not.toHaveBeenCalled();
      expect(getReservationByIdOrThrow).not.toHaveBeenCalled();
    });

    it('answers not_verified without a check passed on this call', async () => {
      verifiedReservationId.mockResolvedValue(null);

      await expect(send()).resolves.toEqual({
        success: false,
        reason: 'not_verified',
      });
      expect(getReservationByIdOrThrow).not.toHaveBeenCalled();
    });

    it.each([
      ['in house', { status: 'checked_in', endDate: '2026-11-20' }],
      [
        'still to come',
        { status: 'confirmed', startDate: '2026-12-01', endDate: '2026-12-03' },
      ],
      ['cancelled', { status: 'canceled' }],
    ])(
      'answers not_checked_out for a stay %s, as a door-code check would pass',
      async (_case, overrides) => {
        getReservationByIdOrThrow.mockResolvedValue(checkedOut(overrides));

        await expect(send()).resolves.toEqual({
          success: false,
          reason: 'not_checked_out',
        });
        expect(client.getReservationFiscalDocuments).not.toHaveBeenCalled();
        nothingSent();
      },
    );

    it('answers invoice_stay_too_old for a stay that checked out more than a year ago', async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        checkedOut({ startDate: '2025-11-10', endDate: '2025-11-17' }),
      );

      await expect(send()).resolves.toEqual({
        success: false,
        reason: 'invoice_stay_too_old',
      });
      nothingSent();
    });

    it("answers no_email_on_reservation without the reservation's own email, even when another guest has one", async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        checkedOut({ guestEmail: undefined }),
      );

      await expect(send()).resolves.toEqual({
        success: false,
        reason: 'no_email_on_reservation',
      });
      nothingSent();
    });

    it('answers reservation_not_found when Cloudbeds has no such reservation', async () => {
      getReservationByIdOrThrow.mockResolvedValue(null);

      await expect(send()).resolves.toEqual({
        success: false,
        reason: 'reservation_not_found',
      });
    });

    it('answers nothing_to_invoice, as a refusal, when the stay has no invoice and no transactions', async () => {
      cloudbeds({ documents: [], sourceId: null });

      await expect(send()).resolves.toEqual({
        success: false,
        reason: 'nothing_to_invoice',
      });
      nothingSent();
      expect(invoiceKpis()).toEqual([KpiStat.CloudbedsGuestInvoiceRefused]);
    });
  });

  describe('failures', () => {
    it('answers reservation_lookup_failed when Cloudbeds cannot be read', async () => {
      getReservationByIdOrThrow.mockRejectedValue(new Error('503'));

      await expect(send()).resolves.toEqual({
        success: false,
        reason: 'reservation_lookup_failed',
      });
      expect(invoiceKpis()).toEqual([KpiStat.CloudbedsGuestInvoiceFailed]);
    });

    it("answers invoice_lookup_failed when the stay's documents cannot be read", async () => {
      cloudbeds({
        failing: {
          getReservationFiscalDocuments: 'Cloudbeds getFiscalDocuments failed',
        },
      });

      await expect(send()).resolves.toEqual({
        success: false,
        reason: 'invoice_lookup_failed',
      });
      nothingSent();
      expect(invoiceKpis()).toEqual([KpiStat.CloudbedsGuestInvoiceFailed]);
    });

    it("never claims success when Cloudbeds doesn't confirm the email", async () => {
      cloudbeds({
        failing: { emailFiscalDocument: 'timeout of 10000ms exceeded' },
      });

      await expect(send()).resolves.toEqual({
        success: false,
        reason: 'invoice_send_failed',
      });
      expect(invoiceKpis()).toEqual([KpiStat.CloudbedsGuestInvoiceFailed]);
    });

    it("never claims success when Cloudbeds doesn't confirm the create, and doesn't try again", async () => {
      cloudbeds({
        documents: [],
        failing: { createReservationInvoice: 'Internal error' },
      });

      await expect(send()).resolves.toEqual({
        success: false,
        reason: 'invoice_send_failed',
      });
      expect(client.createReservationInvoice).toHaveBeenCalledTimes(1);
    });
  });

  describe('limits', () => {
    it(`sends at most ${INVOICE_SENDS_PER_HOUR} an hour for a stay, across calls, failed sends included`, async () => {
      client.emailFiscalDocument.mockRejectedValueOnce(
        new CloudbedsAPIError('Internal error', 500),
      );
      await expect(send()).resolves.toMatchObject({ success: false });
      await expect(
        send({ sessionId: OTHER_SESSION_ID }),
      ).resolves.toMatchObject({ success: true });

      await expect(
        send({ sessionId: '55555555-5555-4555-8555-555555555555' }),
      ).resolves.toEqual({ success: false, reason: 'too_many_invoices' });
      expect(client.emailFiscalDocument).toHaveBeenCalledTimes(2);

      now = new Date(NOW.getTime() + 61 * 60 * 1000);
      await expect(send()).resolves.toMatchObject({ success: true });
    });

    it(`sends at most ${INVOICE_SENDS_PER_HOUR} an hour on one call, whatever the stay`, async () => {
      for (const id of ['1000000000001', '1000000000002']) {
        verifiedReservationId.mockResolvedValueOnce(id);
        await expect(send()).resolves.toMatchObject({ success: true });
      }

      verifiedReservationId.mockResolvedValueOnce('1000000000003');
      await expect(send()).resolves.toEqual({
        success: false,
        reason: 'too_many_invoices',
      });
    });

    it('counts the hour from when a send happens, not from when its request came in', async () => {
      // The first request arrives at NOW, but its Cloudbeds lookup takes 2 s, so it sends at NOW + 2 s.
      getReservationByIdOrThrow.mockImplementationOnce(
        async (_hotel, id: string) => {
          now = new Date(NOW.getTime() + 2000);
          return checkedOut({ reservationID: id });
        },
      );
      await expect(send()).resolves.toMatchObject({ success: true });
      now = new Date(NOW.getTime() + 3000);
      await expect(
        send({ sessionId: OTHER_SESSION_ID }),
      ).resolves.toMatchObject({ success: true });

      // An hour and 1 s after the first request: both sends were less than an hour ago.
      now = new Date(NOW.getTime() + 60 * 60 * 1000 + 1000);
      await expect(
        send({ sessionId: '55555555-5555-4555-8555-555555555555' }),
      ).resolves.toEqual({ success: false, reason: 'too_many_invoices' });
    });

    it('lets one of two requests at once for different stays through when the call has one send left', async () => {
      verifiedReservationId.mockResolvedValueOnce('1000000000001');
      await expect(send()).resolves.toMatchObject({ success: true });

      verifiedReservationId
        .mockResolvedValueOnce('1000000000002')
        .mockResolvedValueOnce('1000000000003');
      const results = await Promise.all([send(), send()]);

      expect(results).toEqual(
        expect.arrayContaining([
          { success: true, sent_to: 'a•••@laura2.com', invoice: 'existing' },
          { success: false, reason: 'too_many_invoices' },
        ]),
      );
      expect(client.emailFiscalDocument).toHaveBeenCalledTimes(2);
    });

    it('answers a second request for a stay whose send is running with that send’s result, sending once', async () => {
      cloudbeds({ documents: [] });

      const [first, second] = await Promise.all([
        send(),
        send({ sessionId: OTHER_SESSION_ID }),
      ]);

      expect(first).toEqual({
        success: true,
        sent_to: 'a•••@laura2.com',
        invoice: 'created',
      });
      expect(second).toEqual(first);
      expect(client.createReservationInvoice).toHaveBeenCalledTimes(1);
      expect(getReservationByIdOrThrow).toHaveBeenCalledTimes(1);
    });
  });
});

describe('InvoiceDeliveryService with the guest check', () => {
  const ctx = installPgMemTestContextWithoutHotel();
  let getReservationByIdOrThrow: jest.Mock;
  let sendMessage: jest.Mock;
  let client: FakeCloudbedsFiscalClient;
  let verification: GuestVerificationService;
  let service: InvoiceDeliveryService;
  let spies: jest.SpyInstance[];

  beforeEach(() => {
    getReservationByIdOrThrow = jest.fn().mockResolvedValue(checkedOut());
    sendMessage = jest.fn().mockResolvedValue('SM-1');
    client = fakeCloudbedsFiscalClient();
    const cloudbeds = { getReservationByIdOrThrow } as unknown as Pick<
      CloudbedsReservationService,
      'getReservationByIdOrThrow'
    >;
    verification = new GuestVerificationService(
      new GuestVerificationRepository(ctx.knex),
      {
        findReservationWithDetails: jest.fn().mockResolvedValue(null),
      } as unknown as Pick<ReservationRepository, 'findReservationWithDetails'>,
      cloudbeds,
      { sendMessage } as unknown as Pick<SMSNotificationService, 'sendMessage'>,
      () => NOW,
      () => 'test-secret',
    );
    service = new InvoiceDeliveryService(
      verification,
      cloudbeds,
      new CloudbedsGuestInvoiceService(client, async () => CTX),
      () => NOW,
    );
    spies = [
      jest.spyOn(kpiLogger, 'logKpi').mockImplementation(() => undefined),
      ...(['info', 'warn', 'error'] as const).map((level) =>
        jest.spyOn(logger, level).mockImplementation(() => logger),
      ),
    ];
  });

  afterEach(() => {
    spies.forEach((spy) => spy.mockRestore());
  });

  async function passedCheck(purpose?: GuestVerificationPurpose) {
    const sent = await verification.sendCode(HOTEL, CONFIGURATION, {
      sessionId: SESSION_ID,
      sessionType: SessionType.CALL,
      bookingId: RESERVATION_ID,
      customerName: 'Ada Lovelace',
      purpose,
    });
    if (!sent.success) return sent;
    const message: string = sendMessage.mock.calls[0][0].content.message;
    const code = /conversation: (\d{6})\./.exec(message)?.[1] ?? '';
    const checked = await verification.checkCode(HOTEL, CONFIGURATION, {
      sessionId: SESSION_ID,
      sessionType: SessionType.CALL,
      verificationId: sent.verification_id,
      code,
    });
    if (!checked.success) throw new Error(`not passed: ${checked.reason}`);
    return sent;
  }

  it('emails the invoice after the caller passes the invoice check on the call', async () => {
    const sent = await passedCheck(GuestVerificationPurpose.INVOICE);
    if (!sent.success) throw new Error(`not sent: ${sent.reason}`);

    await expect(
      service.sendInvoice(HOTEL, CONFIGURATION, {
        sessionId: SESSION_ID,
        sessionType: SessionType.CALL,
        verificationId: sent.verification_id,
      }),
    ).resolves.toEqual({
      success: true,
      sent_to: 'a•••@laura2.com',
      invoice: 'existing',
    });
    expect(client.emailFiscalDocument).toHaveBeenCalledWith(
      FAKE_INVOICE_ID,
      [ADA_EMAIL],
      CTX,
      expect.anything(),
    );
  });

  it('sends nothing on another call that only has the id', async () => {
    const sent = await passedCheck(GuestVerificationPurpose.INVOICE);
    if (!sent.success) throw new Error(`not sent: ${sent.reason}`);

    await expect(
      service.sendInvoice(HOTEL, CONFIGURATION, {
        sessionId: OTHER_SESSION_ID,
        sessionType: SessionType.CALL,
        verificationId: sent.verification_id,
      }),
    ).resolves.toEqual({ success: false, reason: 'not_verified' });
    expect(client.emailFiscalDocument).not.toHaveBeenCalled();
  });

  it('sends no invoice for a stay still in house, even after a door-code check passed', async () => {
    getReservationByIdOrThrow.mockResolvedValue(
      checkedOut({ status: 'checked_in', endDate: '2026-11-20' }),
    );
    const sent = await passedCheck();
    if (!sent.success) throw new Error(`not sent: ${sent.reason}`);

    await expect(
      service.sendInvoice(HOTEL, CONFIGURATION, {
        sessionId: SESSION_ID,
        sessionType: SessionType.CALL,
        verificationId: sent.verification_id,
      }),
    ).resolves.toEqual({ success: false, reason: 'not_checked_out' });
    expect(client.emailFiscalDocument).not.toHaveBeenCalled();
  });
});
