/* global beforeEach, describe, expect, it, jest */
jest.mock('@/mews/client/MewsClient', () => ({
  mewsClient: {
    getAgeCategories: jest.fn(),
    getResourceCategories: jest.fn(),
    getRates: jest.fn(),
    addReservations: jest.fn(),
    searchCustomers: jest.fn(),
    createCustomer: jest.fn(),
  },
}));

jest.mock('@/mews/services/tokenService', () => ({
  mewsTokenService: {
    resolveChainId: jest.fn().mockResolvedValue('chain-1'),
  },
}));

jest.mock('@/services/hotelConfiguration/hotelConfigurationService', () => ({
  hotelConfigurationService: {
    getHotelConfigurationByHotelId: jest.fn(),
  },
}));

import { ReservationPaymentStatus } from '@/dtos/enum/ReservationPaymentStatus';
import { Reservation as ReservationDTO } from '@/dtos/Reservation';
import { BadRequestError } from '@/errors/BadRequestError';
import { PmsBookingOutcomeUnknownError } from '@/errors/PmsBookingOutcomeUnknownError';
import { mewsClient } from '@/mews/client/MewsClient';
import { MewsReservationService } from '@/mews/services/reservationService';
import { MewsCredentials, MewsService } from '@/mews/types';
import { Hotel } from '@/models/Hotel';
import { CreateReservationParams } from '@/pms/types/IPMSReservationService';
import { HotelService } from '@/services/hotel/hotelService';
import { hotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { AxiosError } from 'axios';

const SERVICE_ID = 'service-stay';
const CATEGORY_ID = 'category-double';
const RATE_ID = 'rate-ff';
const CREDENTIALS: MewsCredentials = {
  clientToken: 'ct',
  accessToken: 'at',
  client: 'Test 1.0.0',
  enterpriseId: 'enterprise-1',
};
const SERVICE = {
  Id: SERVICE_ID,
  IsActive: true,
  Data: {
    Discriminator: 'Bookable',
    Value: { EndOffset: 'P0M0DT11H0M0S', TimeUnitPeriod: 'Day' },
  },
} as unknown as MewsService;
const GUEST = {
  first_name: 'Anna',
  last_name: 'Schmidt',
  email: 'anna@example.com',
  // An email guest's phone_number is the thread id until they give a number.
  phone_number: '1a181de4abf562b1',
};

function params(
  overrides: Partial<ReservationDTO> = {},
): CreateReservationParams {
  const reservation = {
    id: 'reservation-1',
    booking_id: 'BK1001',
    hotel_id: 'hotel-1',
    room_id: CATEGORY_ID,
    check_in: '2027-03-12',
    check_out: '2027-03-14',
    num_adults: 2,
    num_children: 0,
    payment_status: ReservationPaymentStatus.NOT_APPLICABLE,
    payments: null,
    customer: GUEST,
    quote: { quote_object: { rate_id: RATE_ID } },
    notes_from_partner:
      "Booked by Email AI on the guest's written confirmation of 7 Dec 2026. No payment taken.",
    ...overrides,
  } as unknown as ReservationDTO;
  return {
    reservation,
    customer: reservation.customer,
    quote: reservation.quote!,
    notes_from_partner: reservation.notes_from_partner,
  } as unknown as CreateReservationParams;
}

function makeService(): MewsReservationService {
  const hotelService = {
    getHotelById: jest.fn().mockResolvedValue({
      id: 'hotel-1',
      timezone: 'Europe/Berlin',
      assistant_phone_number: '+4934100000',
    } as Hotel),
  } as unknown as HotelService;
  return new MewsReservationService(hotelService);
}

const create = (p: CreateReservationParams) =>
  makeService().createReservations([p], CREDENTIALS, [SERVICE], true);

const addCall = () =>
  (mewsClient.addReservations as jest.Mock).mock.calls[0][0];

const withConfig = (sendMewsConfirmationEmail?: boolean) =>
  (
    hotelConfigurationService.getHotelConfigurationByHotelId as jest.Mock
  ).mockResolvedValue({
    rate_code_config: {
      book_without_payment: {
        rates: ['FF'],
        ...(sendMewsConfirmationEmail !== undefined && {
          send_mews_confirmation_email: sendMewsConfirmationEmail,
        }),
      },
    },
  });

beforeEach(() => {
  jest.clearAllMocks();
  (mewsClient.getAgeCategories as jest.Mock).mockResolvedValue([
    {
      Id: 'age-adult',
      ServiceId: SERVICE_ID,
      Classification: 'Adult',
      IsActive: true,
    },
  ]);
  (mewsClient.getResourceCategories as jest.Mock).mockResolvedValue([
    { Id: CATEGORY_ID, ServiceId: SERVICE_ID },
  ]);
  (mewsClient.getRates as jest.Mock).mockResolvedValue([
    { Id: RATE_ID, ServiceId: SERVICE_ID, IsActive: true, IsEnabled: true },
  ]);
  (mewsClient.searchCustomers as jest.Mock).mockResolvedValue([]);
  (mewsClient.createCustomer as jest.Mock).mockResolvedValue({
    Id: 'customer-new',
  });
  (mewsClient.addReservations as jest.Mock).mockResolvedValue({
    Reservations: [
      { Identifier: 'BK1001', Reservation: { Id: 'mews-1', Number: '3610' } },
    ],
  });
  withConfig(true);
});

describe('MewsReservationService.createReservations without a Dextr payment', () => {
  it("creates the guest's Mews profile from their name and email, never the thread id", async () => {
    await create(params());

    expect(mewsClient.searchCustomers).toHaveBeenCalledWith(
      { emails: ['anna@example.com'] },
      expect.objectContaining({ chainId: 'chain-1' }),
    );
    expect(mewsClient.createCustomer).toHaveBeenCalledWith(
      { FirstName: 'Anna', LastName: 'Schmidt', Email: 'anna@example.com' },
      expect.objectContaining({ chainId: 'chain-1' }),
    );
    const [item] = addCall().Reservations;
    expect(item.CustomerId).toBe('customer-new');
    expect(item).not.toHaveProperty('CreditCardId');
    expect(item.Notes).toBe(
      "Booked by Email AI on the guest's written confirmation of 7 Dec 2026. No payment taken.",
    );
  });

  it('reuses a Mews profile with the same email', async () => {
    (mewsClient.searchCustomers as jest.Mock).mockResolvedValue([
      { Id: 'customer-existing' },
    ]);

    await create(params());

    expect(mewsClient.createCustomer).not.toHaveBeenCalled();
    expect(addCall().Reservations[0].CustomerId).toBe('customer-existing');
  });

  it("sends the guest's phone number, stored without its +, as E.164", async () => {
    await create(
      params({
        customer: { ...GUEST, phone_number: '4915112345678' },
      } as never),
    );

    expect(mewsClient.searchCustomers).toHaveBeenCalledWith(
      { emails: ['anna@example.com'], phoneNumbers: ['+4915112345678'] },
      expect.anything(),
    );
  });

  it.each([
    [true, true],
    [false, false],
    [undefined, false],
  ])(
    'with send_mews_confirmation_email %s, asks Mews to send its confirmation: %s',
    async (setting, expected) => {
      withConfig(setting);

      await create(params());

      expect(addCall().SendConfirmationEmail).toBe(expected);
    },
  );

  it('refuses a guest without a last name before calling Mews', async () => {
    await expect(
      create(params({ customer: { ...GUEST, last_name: ' ' } } as never)),
    ).rejects.toThrow(BadRequestError);
    expect(mewsClient.addReservations).not.toHaveBeenCalled();
  });
});

describe('MewsReservationService.createReservations after a card payment', () => {
  it('uses the customer and card from the payment, as before', async () => {
    await create(
      params({
        payment_status: undefined,
        payments: [
          {
            metadata: {
              mews_account_id: 'customer-paid',
              mews_credit_card_id: 'card-1',
            },
          },
        ],
      } as never),
    );

    expect(mewsClient.searchCustomers).not.toHaveBeenCalled();
    expect(
      hotelConfigurationService.getHotelConfigurationByHotelId,
    ).not.toHaveBeenCalled();
    const call = addCall();
    expect(call.SendConfirmationEmail).toBe(false);
    expect(call.Reservations[0]).toMatchObject({
      CustomerId: 'customer-paid',
      CreditCardId: 'card-1',
    });
  });
});

describe('MewsReservationService.createReservations when reservations/add fails', () => {
  const httpError = (status?: number) =>
    new AxiosError(
      'request failed',
      status ? 'ERR_BAD_RESPONSE' : 'ECONNABORTED',
      undefined,
      undefined,
      status ? ({ status } as never) : undefined,
    );

  it.each([
    ['no answer', undefined],
    ['a server error', 503],
  ])(
    'reports an unknown outcome on %s, since Mews may have booked the stay',
    async (_label, status) => {
      (mewsClient.addReservations as jest.Mock).mockRejectedValue(
        httpError(status),
      );

      await expect(create(params())).rejects.toBeInstanceOf(
        PmsBookingOutcomeUnknownError,
      );
    },
  );

  it('passes on a refusal, since Mews booked nothing', async () => {
    const refusal = httpError(400);
    (mewsClient.addReservations as jest.Mock).mockRejectedValue(refusal);

    await expect(create(params())).rejects.toBe(refusal);
  });
});
