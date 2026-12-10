/* global afterEach, beforeEach, describe, expect, it, jest */
jest.mock('@/services/hotel/hotelService', () => ({
  hotelService: {
    getHotelById: jest.fn(),
    getHotelByAssistantPhoneNumber: jest.fn(),
  },
}));

jest.mock('@/services/hotelConfiguration/hotelConfigurationService', () => ({
  hotelConfigurationService: {
    getHotelConfigurationByHotelId: jest.fn(),
    getExternalAuthConfigByHotelId: jest.fn(),
  },
}));

jest.mock('@/utils/httpClient', () => ({
  createHttpClient: jest.fn(() => ({
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    interceptors: {
      request: { use: jest.fn() },
      response: { use: jest.fn() },
    },
  })),
}));

jest.mock('@/utils/kpiLogger', () => ({
  ...jest.requireActual('@/utils/kpiLogger'),
  logKpi: jest.fn(),
}));

jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

import { CloudbedsClient } from '@/cloudbeds/client/CloudbedsClient';
import {
  CloudbedsAPIError,
  CloudbedsRoomUnavailableError,
} from '@/cloudbeds/errors';
import {
  CloudbedsReservationService,
  RATE_PLAN_CHANGED_MESSAGE,
} from '@/cloudbeds/services/reservationService';
import {
  CloudbedsRoomType,
  CloudbedsRoomTypeRatePlan,
  CloudbedsTaxOrFee,
} from '@/cloudbeds/types';
import { Customer } from '@/dtos/Customer';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { Quote } from '@/dtos/Quote';
import { Reservation as ReservationDTO } from '@/dtos/Reservation';
import { Hotel } from '@/models/Hotel';
import { PMSQuote } from '@/pms/types/Quote';
import { hotelService } from '@/services/hotel/hotelService';
import { hotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { Country, PaymentProvider } from '@/types/enums';
import { encrypt } from '@/utils/encryption';
import { KpiStat, logKpi } from '@/utils/kpiLogger';
import logger from '@/utils/logger';

const ASSISTANT_PHONE = '+15551234567';
// Monday and Tuesday nights, far enough ahead that no date is ever corrected.
const CHECK_IN = '2099-12-14';
const CHECK_OUT = '2099-12-16';
const QUEEN = '674377';
const KING = '674378';

const PUBLIC_RATE_PLANS_ON = {
  rate_code_config: { public_rate_plans: true },
};

function buildHotel(): Hotel {
  return {
    id: 'hotel-uuid-1',
    name: 'Test Hotel',
    business_id: '320454',
    pms_provider: 'cloudbeds',
    assistant_phone_number: ASSISTANT_PHONE,
    country: Country.US,
    timezone: 'America/New_York',
    telegram_check_in_group_id: 'group-1',
    telegram_alerts_group_id: 'group-2',
    sms_number: ASSISTANT_PHONE,
    internal_phone_number: '+15551234568',
    url: 'https://hotel.test',
    address: '1 Test St',
    image_url: 'https://hotel.test/image.png',
    currency: 'USD',
    payment_provider: PaymentProvider.CLOUDBEDS_SDK,
    created_at: new Date(),
    updated_at: new Date(),
  };
}

function planRow(
  roomTypeID: string,
  ratePlanNamePublic: string,
  roomRateID: string,
  nightlyRates: number[],
  overrides: Partial<CloudbedsRoomTypeRatePlan> = {},
): CloudbedsRoomTypeRatePlan {
  return {
    propertyID: '320454',
    roomTypeID,
    roomTypeName: roomTypeID === QUEEN ? 'Deluxe Queen' : 'Deluxe King',
    roomsAvailable: 3,
    roomRateID,
    ratePlanNamePublic,
    roomRateDetailed: nightlyRates.map((rate, index) => ({
      date: `2099-12-${14 + index}`,
      rate,
    })),
    ...overrides,
  };
}

/** What getAvailableRoomTypes answers for the stay: Weekday Savings undercuts the Queen's default plan, the King has only its default plan, and the 2-night-minimum plan is absent. */
const RATE_PLAN_ROWS = [
  planRow(QUEEN, 'default', '100', [159, 159]),
  planRow(QUEEN, 'Weekday Savings', '200', [135.15, 135.15]),
  planRow(QUEEN, 'Breakfast', '300', [189, 189]),
  planRow(KING, 'default', '110', [199, 199]),
];

const TEN_PERCENT_TAX: CloudbedsTaxOrFee = {
  taxID: 'tax-1',
  name: 'Occupancy Tax',
  code: 'OCC',
  amount: '10',
  amountAdult: null,
  amountChild: null,
  amountRateBased: [],
  amountType: 'percentage',
  inclusiveOrExclusive: 'exclusive',
  isDeleted: false,
  type: 'tax',
  kind: null,
  availableFor: ['rate'],
  isRoomTypeRestricted: false,
  roomTypes: [],
  feesCharged: [],
  taxesCharged: [],
};

const customer = {
  id: 'cust-uuid-1',
  hotel_id: 'hotel-uuid-1',
  phone_number: ASSISTANT_PHONE,
  first_name: 'Jane',
  last_name: 'Doe',
  email: 'jane@example.com',
  address: { postal_code: '10001', country: 'US' },
} as Customer;

/** The quote getQuote stores for the Queen on Weekday Savings: 270.30 + 10% tax. */
function weekdaySavingsQuote(overrides: Partial<PMSQuote> = {}): PMSQuote {
  return {
    base_rate: 270.3,
    taxes: 27.03,
    fees: 0,
    total_amount: 297.33,
    amountCharged: 297.33,
    rate_id: '200',
    rate_code: 'Weekday Savings',
    standard_total: 318,
    total_before_pet_fee: 297.33,
    ...overrides,
  };
}

function buildRoom(
  quoteObject: PMSQuote | undefined,
  overrides: Partial<ReservationDTO> = {},
): ReservationDTO {
  return {
    id: 'res-uuid-1',
    booking_id: 'BK98765',
    hotel_id: 'hotel-uuid-1',
    business_id: '320454',
    pms_provider: 'cloudbeds',
    room_id: Number(QUEEN),
    room_type: 'Deluxe Queen',
    status: ReservationStatus.INACTIVE,
    check_in: new Date(CHECK_IN),
    check_out: new Date(CHECK_OUT),
    num_adults: 2,
    num_children: 0,
    phone_number: ASSISTANT_PHONE,
    customer,
    quote: {
      total_amount: quoteObject?.total_amount ?? 0,
      quote_object: quoteObject,
    } as Quote,
    ...overrides,
  } as ReservationDTO;
}

const kpiStats = () =>
  (logKpi as jest.Mock).mock.calls.map(([args]) => args.stat);

describe('Cloudbeds public rate plans (rate_code_config.public_rate_plans)', () => {
  let client: CloudbedsClient;
  let service: CloudbedsReservationService;
  let ratePlansSpy: jest.SpyInstance;
  let getRateSpy: jest.SpyInstance;
  let getRoomTypesSpy: jest.SpyInstance;
  let getAvailableRoomTypesSpy: jest.SpyInstance;
  let postReservationSpy: jest.SpyInstance;

  const setHotelConfig = (hotelConfig: Record<string, unknown> | null) =>
    (
      hotelConfigurationService.getHotelConfigurationByHotelId as jest.Mock
    ).mockResolvedValue(hotelConfig);

  beforeEach(() => {
    client = new CloudbedsClient();
    service = new CloudbedsReservationService(client);

    ratePlansSpy = jest
      .spyOn(client, 'getAvailableRoomTypesWithRatePlans')
      .mockResolvedValue(RATE_PLAN_ROWS);
    const defaultRoomTypes: CloudbedsRoomType[] = [
      {
        propertyID: '320454',
        roomTypeID: QUEEN,
        roomTypeName: 'Deluxe Queen',
        roomsAvailable: 3,
      },
    ];
    getRoomTypesSpy = jest
      .spyOn(client, 'getRoomTypes')
      .mockResolvedValue(defaultRoomTypes);
    getAvailableRoomTypesSpy = jest
      .spyOn(client, 'getAvailableRoomTypes')
      .mockResolvedValue(defaultRoomTypes);
    getRateSpy = jest.spyOn(client, 'getRate').mockResolvedValue({
      rateID: '100',
      isDerived: false,
      roomRate: 318,
      totalRate: 318,
      roomsAvailable: 3,
      daysOfWeek: null,
      roomRateDetailed: [
        { date: CHECK_IN, rate: 159, totalRate: 159, roomsAvailable: 3 },
        { date: '2099-12-15', rate: 159, totalRate: 159, roomsAvailable: 3 },
      ],
    });
    jest.spyOn(client, 'getTaxesAndFees').mockResolvedValue([TEN_PERCENT_TAX]);
    jest.spyOn(client, 'getItems').mockResolvedValue([
      {
        itemID: 'item-1',
        itemType: 'service',
        sku: 'PET',
        itemCode: 'PET',
        name: 'Pet Fee',
        categoryID: null,
        categoryName: '',
        description: '',
        price: 50,
        stockInventory: false,
        itemQuantity: null,
        reorderThreshold: null,
        reorderNeeded: null,
        grandTotal: 50,
      } as never,
    ]);
    postReservationSpy = jest
      .spyOn(client, 'postReservation')
      .mockResolvedValue({
        reservationID: 'CB-1',
        grandTotal: 297.33,
        unassigned: [],
      } as never);

    (
      hotelService.getHotelByAssistantPhoneNumber as jest.Mock
    ).mockResolvedValue(buildHotel());
    (hotelService.getHotelById as jest.Mock).mockResolvedValue(buildHotel());
    (
      hotelConfigurationService.getExternalAuthConfigByHotelId as jest.Mock
    ).mockResolvedValue({
      apiToken: encrypt('cbat_test_token'),
      disabledAt: null,
    });
    setHotelConfig(null);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  const availabilityParams = {
    start_date: CHECK_IN,
    end_date: CHECK_OUT,
    num_adults: 2,
    num_children: 0,
    session_type: SessionType.CALL,
    booking_link: false,
  };

  describe('availability', () => {
    it('switch off: prices every room type with getRate exactly as before', async () => {
      const result = await service.getRoomAvailabilityWithQuoteV2(
        availabilityParams,
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      expect(getAvailableRoomTypesSpy).toHaveBeenCalledTimes(1);
      expect(getRateSpy).toHaveBeenCalledTimes(1);
      expect(ratePlansSpy).not.toHaveBeenCalled();
      expect(result.groups).toHaveLength(1);
      expect(result.groups[0]).not.toHaveProperty('rate_plan');
      expect(result.groups[0].pricing.base_rate).toBe(318);
    });

    it('switch off: the lite text says nothing about rate plans', async () => {
      const result = await service.getRoomAvailabilityWithQuoteLiteV2(
        availabilityParams,
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      expect(result.groups[0]['Deluxe Queen']).not.toContain("hotel's '");
      expect(ratePlansSpy).not.toHaveBeenCalled();
    });

    it('switch on: quotes the cheapest public plan from one getAvailableRoomTypes call, with no getRate', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);

      const result = await service.getRoomAvailabilityWithQuoteV2(
        availabilityParams,
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      expect(getRateSpy).not.toHaveBeenCalled();
      expect(getAvailableRoomTypesSpy).not.toHaveBeenCalled();
      expect(ratePlansSpy).toHaveBeenCalledTimes(1);
      expect(ratePlansSpy).toHaveBeenCalledWith(
        {
          propertyIDs: '320454',
          startDate: CHECK_IN,
          endDate: CHECK_OUT,
          adults: 2,
          children: 0,
        },
        expect.anything(),
      );

      const queen = result.groups.find((g) => g.room_id === QUEEN)!;
      // Taxes are worked out on the discounted price.
      expect(queen.pricing).toEqual(
        expect.objectContaining({
          base_rate: 270.3,
          taxes: 27.03,
          total_amount: 297.33,
          amountCharged: 297.33,
        }),
      );
      expect(queen.pricing.stay_dates.map((n) => n.rate_amount)).toEqual([
        135.15, 135.15,
      ]);
      expect(queen.rate_plan).toEqual({
        rate_id: '200',
        rate_code: 'Weekday Savings',
        standard_total: 318,
      });
      expect(queen.raw_response.rateID).toBe('200');

      const king = result.groups.find((g) => g.room_id === KING)!;
      expect(king.pricing.base_rate).toBe(398);
      expect(king.rate_plan).toEqual({
        rate_id: '110',
        rate_code: null,
        standard_total: 398,
      });
    });

    it('switch on: the getRoomTypes-based route uses the rate plans too', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);

      const result = await service.getRoomAvailabilityWithQuote(
        availabilityParams,
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      expect(getRoomTypesSpy).not.toHaveBeenCalled();
      expect(getRateSpy).not.toHaveBeenCalled();
      expect(result.groups.map((g) => g.rate_plan?.rate_id)).toEqual([
        '200',
        '110',
      ]);
    });

    it('switch on: never quotes an excluded plan', async () => {
      setHotelConfig({
        rate_code_config: {
          public_rate_plans: true,
          exclude_rate_plans: ['weekday savings'],
        },
      });

      const result = await service.getRoomAvailabilityWithQuoteV2(
        availabilityParams,
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      const queen = result.groups.find((g) => g.room_id === QUEEN)!;
      expect(queen.rate_plan?.rate_id).toBe('100');
      expect(queen.pricing.base_rate).toBe(318);
    });

    it('switch on: leaves out a room type with no plan covering every night', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);
      ratePlansSpy.mockResolvedValue([
        planRow(QUEEN, 'Stay 2 Save', '400', [99]),
        planRow(KING, 'default', '110', [199, 199]),
      ]);

      const result = await service.getRoomAvailabilityWithQuoteV2(
        availabilityParams,
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      expect(result.groups.map((g) => g.room_id)).toEqual([KING]);
    });

    it('switch on: the lite text names a discounted plan and the standard rate, and not the default plan', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);

      const result = await service.getRoomAvailabilityWithQuoteLiteV2(
        availabilityParams,
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      const queenText = result.groups[0]['Deluxe Queen'];
      expect(queenText).toContain(
        'has a base rate of $270.30 for 2 nights, taxes of $27.03, fees of $0.00, and a total of $297.33.',
      );
      expect(queenText).toContain(
        "This is the hotel's 'Weekday Savings' rate (standard rate $318.00 before taxes and fees).",
      );
      expect(result.groups[1]['Deluxe King']).not.toContain("hotel's '");
    });
  });

  describe('getQuote', () => {
    const quoteRequest = {
      business_id: '320454',
      room_id: QUEEN,
      check_in: CHECK_IN,
      check_out: CHECK_OUT,
      num_adults: 2,
      num_children: 0,
      hotel_id: 'hotel-uuid-1',
      caller_phone_num: ASSISTANT_PHONE,
      num_pets: 0,
    };

    it('switch off: prices with getRate and carries no rate plan', async () => {
      const quote = await service.getQuote(quoteRequest);

      expect(getRateSpy).toHaveBeenCalledTimes(1);
      expect(ratePlansSpy).not.toHaveBeenCalled();
      expect(quote.base_rate).toBe(318);
      expect(quote).not.toHaveProperty('rate_id');
      expect(quote).not.toHaveProperty('rate_code');
      expect(quote).not.toHaveProperty('standard_total');
    });

    it('switch on: re-runs the selection and returns the plan id, name and standard total', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);

      const quote = await service.getQuote(quoteRequest);

      expect(getRateSpy).not.toHaveBeenCalled();
      expect(quote).toEqual(
        expect.objectContaining({
          base_rate: 270.3,
          taxes: 27.03,
          total_amount: 297.33,
          rate_id: '200',
          rate_code: 'Weekday Savings',
          standard_total: 318,
          total_before_pet_fee: 297.33,
        }),
      );
      expect(quote.raw_response.rateID).toBe('200');
    });

    it('switch on: a default-plan quote has a rate id and no rate code', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);

      const quote = await service.getQuote({ ...quoteRequest, room_id: KING });

      expect(quote.rate_id).toBe('110');
      expect(quote.rate_code).toBeNull();
    });

    it('switch on: keeps the pet fee out of the total Cloudbeds should book', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);

      const quote = await service.getQuote({ ...quoteRequest, num_pets: 1 });

      expect(quote.total_amount).toBe(347.33);
      expect(quote.total_before_pet_fee).toBe(297.33);
    });

    it('switch on: honours the requested rate code while it is still bookable', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);

      const quote = await service.getQuote({
        ...quoteRequest,
        rate_code: 'Breakfast',
      });

      expect(quote.rate_id).toBe('300');
      expect(quote.base_rate).toBe(378);
    });

    it('switch on: refuses to quote a room type no plan can book, without falling back to getRate', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);
      ratePlansSpy.mockResolvedValue([
        planRow(QUEEN, 'Stay 2 Save', '400', [99]),
      ]);

      await expect(service.getQuote(quoteRequest)).rejects.toBeInstanceOf(
        CloudbedsRoomUnavailableError,
      );
      expect(getRateSpy).not.toHaveBeenCalled();
    });
  });

  describe('createReservation', () => {
    const params = (quoteObject: PMSQuote | undefined) => {
      const reservation = buildRoom(quoteObject);
      return {
        reservation,
        customer,
        quote: reservation.quote!,
      };
    };

    it('switch off: sends no roomRateID and makes no extra Cloudbeds call, even for a quote with a rate id', async () => {
      await service.createReservation(params(weekdaySavingsQuote()));

      expect(ratePlansSpy).not.toHaveBeenCalled();
      expect(postReservationSpy.mock.calls[0][0].rooms).toEqual([
        { roomTypeID: QUEEN, quantity: 1 },
      ]);
      expect(kpiStats()).not.toContain(KpiStat.PmsQuotedPriceMismatch);
    });

    it('switch on: books the quoted plan with its roomRateID once Cloudbeds still offers it at the quoted price', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);

      await service.createReservation(params(weekdaySavingsQuote()));

      expect(ratePlansSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          startDate: CHECK_IN,
          endDate: CHECK_OUT,
          adults: 2,
          children: 0,
        }),
        expect.anything(),
      );
      expect(ratePlansSpy.mock.calls[0][2]).toBeUndefined();
      expect(postReservationSpy).toHaveBeenCalledTimes(1);
      expect(postReservationSpy.mock.calls[0][0].rooms).toEqual([
        { roomTypeID: QUEEN, quantity: 1, roomRateID: '200' },
      ]);
      expect(kpiStats()).not.toContain(KpiStat.PmsQuotedPriceMismatch);
      expect(kpiStats()).not.toContain(
        KpiStat.CloudbedsRatePlanNoLongerOffered,
      );
    });

    it('switch on: a quote made before the switch books the base plan as before', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);

      await service.createReservation(
        params({
          base_rate: 318,
          taxes: 31.8,
          fees: 0,
          total_amount: 349.8,
          amountCharged: 349.8,
        }),
      );

      expect(ratePlansSpy).not.toHaveBeenCalled();
      expect(postReservationSpy.mock.calls[0][0].rooms).toEqual([
        { roomTypeID: QUEEN, quantity: 1 },
      ]);
    });

    it('switch on: refuses to book a plan Cloudbeds no longer offers for the stay, without booking the base plan instead', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);
      // Cloudbeds would accept roomRateID 400 even for one night, but
      // getAvailableRoomTypes no longer lists the 2-night-minimum plan.
      ratePlansSpy.mockResolvedValue(
        RATE_PLAN_ROWS.filter((row) => row.roomRateID !== '400'),
      );

      await expect(
        service.createReservation(
          params(
            weekdaySavingsQuote({
              rate_id: '400',
              rate_code: 'Stay 2 Save',
              base_rate: 198,
            }),
          ),
        ),
      ).rejects.toThrow(RATE_PLAN_CHANGED_MESSAGE);

      expect(postReservationSpy).not.toHaveBeenCalled();
      expect(kpiStats()).toContain(KpiStat.CloudbedsRatePlanNoLongerOffered);
    });

    it('switch on: refuses to book when the quoted plan now costs more', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);
      ratePlansSpy.mockResolvedValue([
        planRow(QUEEN, 'Weekday Savings', '200', [140, 140]),
      ]);

      await expect(
        service.createReservation(params(weekdaySavingsQuote())),
      ).rejects.toThrow(RATE_PLAN_CHANGED_MESSAGE);
      expect(postReservationSpy).not.toHaveBeenCalled();
    });

    it('switch on: refuses to book a plan the hotel has excluded since the quote', async () => {
      setHotelConfig({
        rate_code_config: {
          public_rate_plans: true,
          exclude_rate_plans: ['Weekday Savings'],
        },
      });

      await expect(
        service.createReservation(params(weekdaySavingsQuote())),
      ).rejects.toThrow(RATE_PLAN_CHANGED_MESSAGE);
      expect(postReservationSpy).not.toHaveBeenCalled();
    });

    it('switch on: does not book when Cloudbeds cannot be asked whether the plan is still offered', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);
      ratePlansSpy.mockRejectedValue(new CloudbedsAPIError('timeout', 504));

      await expect(
        service.createReservation(params(weekdaySavingsQuote())),
      ).rejects.toBeInstanceOf(CloudbedsAPIError);
      expect(postReservationSpy).not.toHaveBeenCalled();
    });

    it('switch on: a rate id Cloudbeds refuses fails the booking, with no retry on the base plan', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);
      postReservationSpy.mockRejectedValue(
        new CloudbedsAPIError(
          'We could not accommodate your request. No rate',
          400,
        ),
      );

      await expect(
        service.createReservation(params(weekdaySavingsQuote())),
      ).rejects.toThrow('No rate');
      expect(postReservationSpy).toHaveBeenCalledTimes(1);
    });

    it('switch on: a Cloudbeds total that differs from the quote is logged as critical with a KPI', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);
      postReservationSpy.mockResolvedValue({
        reservationID: 'CB-1',
        grandTotal: 349.8,
        unassigned: [],
      } as never);

      const result = await service.createReservation(
        params(weekdaySavingsQuote()),
      );

      expect(result.reservation_id).toBe('CB-1');
      expect(logKpi).toHaveBeenCalledWith(
        expect.objectContaining({
          stat: KpiStat.PmsQuotedPriceMismatch,
          contextName: 'CloudbedsReservationService.createReservation',
        }),
      );
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining(
          'CRITICAL - Cloudbeds reservation CB-1 totals 349.8 but the guest was quoted 297.33',
        ),
        expect.objectContaining({ difference: 52.47 }),
      );
    });

    it('switch on: a total within 5 cents of the quote is not a mismatch', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);
      postReservationSpy.mockResolvedValue({
        reservationID: 'CB-1',
        grandTotal: 297.36,
        unassigned: [],
      } as never);

      await service.createReservation(params(weekdaySavingsQuote()));

      expect(kpiStats()).not.toContain(KpiStat.PmsQuotedPriceMismatch);
    });

    it('switch on: a missing grandTotal is logged as unchecked, not as a mismatch', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);
      postReservationSpy.mockResolvedValue({
        reservationID: 'CB-1',
        grandTotal: null,
        unassigned: [],
      } as never);

      await service.createReservation(params(weekdaySavingsQuote()));

      expect(kpiStats()).not.toContain(KpiStat.PmsQuotedPriceMismatch);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Cloudbeds returned no grandTotal'),
        expect.anything(),
      );
    });

    it('switch on: compares the booked total without the pet fee, which is posted afterwards', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);
      jest.spyOn(client, 'postItem').mockResolvedValue({} as never);

      await service.createReservation({
        ...params(
          weekdaySavingsQuote({
            fees: 50,
            total_amount: 347.33,
            total_before_pet_fee: 297.33,
          }),
        ),
        reservation: buildRoom(
          weekdaySavingsQuote({
            fees: 50,
            total_amount: 347.33,
            total_before_pet_fee: 297.33,
          }),
          { num_pets: 1 },
        ),
      });

      expect(kpiStats()).not.toContain(KpiStat.PmsQuotedPriceMismatch);
    });
  });

  describe('createReservationsForBooking', () => {
    it('switch on: sends the quoted roomRateID on the shared entry for same-type rooms', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);
      postReservationSpy.mockResolvedValue({
        reservationID: 'CB-1',
        grandTotal: 594.66,
        unassigned: [
          { subReservationID: 'CB-1', roomTypeID: QUEEN },
          { subReservationID: 'CB-1-2', roomTypeID: QUEEN },
        ],
      } as never);

      await service.createReservationsForBooking([
        buildRoom(weekdaySavingsQuote(), { id: 'r1', booking_id: 'BK1_1' }),
        buildRoom(weekdaySavingsQuote(), { id: 'r2', booking_id: 'BK1_2' }),
      ]);

      expect(ratePlansSpy).toHaveBeenCalledTimes(1);
      expect(postReservationSpy.mock.calls[0][0].rooms).toEqual([
        { roomTypeID: QUEEN, quantity: 2, roomRateID: '200' },
      ]);
      expect(kpiStats()).not.toContain(KpiStat.PmsQuotedPriceMismatch);
    });

    it('switch on: same-type rooms on different plans get their own entry and roomID', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);
      jest.spyOn(client, 'getRooms').mockResolvedValue([
        {
          propertyID: '320454',
          rooms: [
            {
              roomID: 'Q1',
              roomName: '101',
              roomTypeID: QUEEN,
              roomTypeName: 'Deluxe Queen',
            },
            {
              roomID: 'Q2',
              roomName: '102',
              roomTypeID: QUEEN,
              roomTypeName: 'Deluxe Queen',
            },
          ],
        },
      ] as never);
      postReservationSpy.mockResolvedValue({
        reservationID: 'CB-1',
        grandTotal: 713.13,
        unassigned: [
          { subReservationID: 'CB-1', roomTypeID: QUEEN },
          { subReservationID: 'CB-1-2', roomTypeID: QUEEN },
        ],
      } as never);

      await service.createReservationsForBooking([
        buildRoom(weekdaySavingsQuote(), { id: 'r1', booking_id: 'BK1_1' }),
        buildRoom(
          weekdaySavingsQuote({
            rate_id: '300',
            rate_code: 'Breakfast',
            base_rate: 378,
            taxes: 37.8,
            total_amount: 415.8,
            total_before_pet_fee: 415.8,
          }),
          { id: 'r2', booking_id: 'BK1_2' },
        ),
      ]);

      expect(postReservationSpy.mock.calls[0][0].rooms).toEqual([
        { roomTypeID: QUEEN, quantity: 1, roomID: 'Q1', roomRateID: '200' },
        { roomTypeID: QUEEN, quantity: 1, roomID: 'Q2', roomRateID: '300' },
      ]);
      expect(kpiStats()).not.toContain(KpiStat.PmsQuotedPriceMismatch);
    });

    it('switch on: a room quoted before the switch, without pets, counts at its total', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);
      const preSwitchQuote: PMSQuote = {
        base_rate: 318,
        taxes: 31.8,
        fees: 0,
        total_amount: 349.8,
        amountCharged: 349.8,
      };
      postReservationSpy.mockResolvedValue({
        reservationID: 'CB-1',
        grandTotal: 647.13,
        unassigned: [
          { subReservationID: 'CB-1', roomTypeID: QUEEN },
          { subReservationID: 'CB-1-2', roomTypeID: QUEEN },
        ],
      } as never);
      jest.spyOn(client, 'getRooms').mockResolvedValue([
        {
          propertyID: '320454',
          rooms: [
            { roomID: 'Q1', roomName: '101', roomTypeID: QUEEN },
            { roomID: 'Q2', roomName: '102', roomTypeID: QUEEN },
          ],
        },
      ] as never);

      await service.createReservationsForBooking([
        buildRoom(weekdaySavingsQuote(), { id: 'r1', booking_id: 'BK1_1' }),
        buildRoom(preSwitchQuote, { id: 'r2', booking_id: 'BK1_2' }),
      ]);

      expect(kpiStats()).not.toContain(KpiStat.PmsQuotedPriceMismatch);
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Cloudbeds total matches the quote'),
        expect.objectContaining({ quotedTotal: 647.13 }),
      );
    });

    it('switch on: a room quoted before the switch with a pet fee skips the total check instead of a false mismatch', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);
      jest.spyOn(client, 'postItem').mockResolvedValue({} as never);
      // Its total includes a $50 pet fee that Cloudbeds' grandTotal doesn't.
      const preSwitchPetQuote: PMSQuote = {
        base_rate: 318,
        taxes: 31.8,
        fees: 50,
        total_amount: 399.8,
        amountCharged: 399.8,
      };
      postReservationSpy.mockResolvedValue({
        reservationID: 'CB-1',
        grandTotal: 647.13,
        unassigned: [
          { subReservationID: 'CB-1', roomTypeID: QUEEN },
          { subReservationID: 'CB-1-2', roomTypeID: QUEEN },
        ],
      } as never);
      jest.spyOn(client, 'getRooms').mockResolvedValue([
        {
          propertyID: '320454',
          rooms: [
            { roomID: 'Q1', roomName: '101', roomTypeID: QUEEN },
            { roomID: 'Q2', roomName: '102', roomTypeID: QUEEN },
          ],
        },
      ] as never);

      await service.createReservationsForBooking([
        buildRoom(weekdaySavingsQuote(), { id: 'r1', booking_id: 'BK1_1' }),
        buildRoom(preSwitchPetQuote, {
          id: 'r2',
          booking_id: 'BK1_2',
          num_pets: 1,
        }),
      ]);

      expect(kpiStats()).not.toContain(KpiStat.PmsQuotedPriceMismatch);
      expect(logger.error).not.toHaveBeenCalledWith(
        expect.stringContaining('CRITICAL - Cloudbeds reservation'),
        expect.anything(),
      );
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          '1 room(s) quoted before public rate plans include a pet fee',
        ),
        expect.anything(),
      );
    });

    it('switch on: books nothing when one room’s quoted plan is no longer offered', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);

      await expect(
        service.createReservationsForBooking([
          buildRoom(weekdaySavingsQuote(), { id: 'r1', booking_id: 'BK1_1' }),
          buildRoom(
            weekdaySavingsQuote({ rate_id: '999', rate_code: 'Gone' }),
            { id: 'r2', booking_id: 'BK1_2' },
          ),
        ]),
      ).rejects.toThrow(RATE_PLAN_CHANGED_MESSAGE);
      expect(postReservationSpy).not.toHaveBeenCalled();
    });

    it('switch off: same-type rooms share one entry without a roomRateID', async () => {
      postReservationSpy.mockResolvedValue({
        reservationID: 'CB-1',
        unassigned: [
          { subReservationID: 'CB-1', roomTypeID: QUEEN },
          { subReservationID: 'CB-1-2', roomTypeID: QUEEN },
        ],
      } as never);

      await service.createReservationsForBooking([
        buildRoom(weekdaySavingsQuote(), { id: 'r1', booking_id: 'BK1_1' }),
        buildRoom(weekdaySavingsQuote(), { id: 'r2', booking_id: 'BK1_2' }),
      ]);

      expect(ratePlansSpy).not.toHaveBeenCalled();
      expect(postReservationSpy.mock.calls[0][0].rooms).toEqual([
        { roomTypeID: QUEEN, quantity: 2 },
      ]);
    });
  });

  describe('promo codes (rate_code_config.promo_codes)', () => {
    const PROMO_ON = {
      rate_code_config: {
        public_rate_plans: true,
        promo_codes: ['APP10'],
      },
    };
    // Cloudbeds returns only the code's plan rows for a call with promoCode:
    // 10% off, which loses to Weekday Savings on the Queen and wins on the King.
    const PROMO_ROWS = [
      planRow(QUEEN, 'Black & Gold', '500', [143.1, 143.1]),
      planRow(KING, 'Black & Gold', '510', [179.1, 179.1]),
    ];
    const withPromoRows = (promoRows: CloudbedsRoomTypeRatePlan[]) =>
      ratePlansSpy.mockImplementation(async (_query, _ctx, promoCode) =>
        promoCode
          ? promoRows.map((row) => ({ ...row, promoCode }))
          : RATE_PLAN_ROWS,
      );
    const promoCallCodes = () =>
      ratePlansSpy.mock.calls.map(([, , promoCode]) => promoCode);

    /** The King on Black & Gold: 358.20 + 10% tax. */
    const blackAndGoldQuote = (overrides: Partial<PMSQuote> = {}) =>
      weekdaySavingsQuote({
        base_rate: 358.2,
        taxes: 35.82,
        total_amount: 394.02,
        amountCharged: 394.02,
        total_before_pet_fee: 394.02,
        rate_id: '510',
        rate_code: 'Black & Gold',
        standard_total: 398,
        promo_code: 'APP10',
        ...overrides,
      });
    const king = (quoteObject: PMSQuote, overrides = {}) =>
      buildRoom(quoteObject, {
        room_id: Number(KING),
        room_type: 'Deluxe King',
        ...overrides,
      });

    beforeEach(() => {
      withPromoRows(PROMO_ROWS);
    });

    it('allowed code: quotes the single lowest of the promo plan and the best public plan per room type', async () => {
      setHotelConfig(PROMO_ON);

      const result = await service.getRoomAvailabilityWithQuoteV2(
        { ...availabilityParams, promo_code: ' app10 ' },
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      expect(promoCallCodes()).toEqual([undefined, 'APP10']);
      const queen = result.groups.find((g) => g.room_id === QUEEN)!;
      expect(queen.rate_plan).toEqual({
        rate_id: '200',
        rate_code: 'Weekday Savings',
        standard_total: 318,
        promo_code_not_applied: {
          promo_code: 'APP10',
          rate_code: 'Black & Gold',
        },
      });
      expect(queen.pricing.base_rate).toBe(270.3);
      const kingGroup = result.groups.find((g) => g.room_id === KING)!;
      expect(kingGroup.rate_plan).toEqual({
        rate_id: '510',
        rate_code: 'Black & Gold',
        standard_total: 398,
        promo_code: 'APP10',
      });
      expect(kingGroup.pricing).toEqual(
        expect.objectContaining({
          base_rate: 358.2,
          taxes: 35.82,
          total_amount: 394.02,
        }),
      );
    });

    it('allowed code: the lite text names the code when it wins and says when it is not lower', async () => {
      setHotelConfig(PROMO_ON);

      const result = await service.getRoomAvailabilityWithQuoteLiteV2(
        { ...availabilityParams, promo_code: 'APP10' },
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      expect(result.groups[0]['Deluxe Queen']).toContain(
        "This is the hotel's 'Weekday Savings' rate (standard rate $318.00 before taxes and fees). The 'Black & Gold' rate (code APP10) isn't lower for these dates.",
      );
      expect(result.groups[1]['Deluxe King']).toContain(
        "This is the hotel's 'Black & Gold' rate (code APP10, standard rate $398.00 before taxes and fees).",
      );
    });

    it('allowed code: a tie goes to the public plan', async () => {
      setHotelConfig(PROMO_ON);
      withPromoRows([planRow(QUEEN, 'Black & Gold', '500', [135.15, 135.15])]);

      const result = await service.getRoomAvailabilityWithQuoteV2(
        { ...availabilityParams, promo_code: 'APP10' },
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      const queen = result.groups.find((g) => g.room_id === QUEEN)!;
      expect(queen.rate_plan?.rate_id).toBe('200');
      expect(queen.rate_plan?.promo_code).toBeUndefined();
    });

    it('allowed code with no plan for a room: says so and quotes the public plan', async () => {
      setHotelConfig(PROMO_ON);
      withPromoRows([]);

      const result = await service.getRoomAvailabilityWithQuoteLiteV2(
        { ...availabilityParams, promo_code: 'APP10' },
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      expect(result.groups[1]['Deluxe King']).toContain(
        'The code APP10 has no rate for this room on these dates.',
      );
    });

    it('allowed code Cloudbeds refuses ("not found"): quotes the public plans instead of failing', async () => {
      setHotelConfig(PROMO_ON);
      ratePlansSpy.mockImplementation(async (_query, _ctx, promoCode) => {
        if (promoCode) {
          throw new CloudbedsAPIError('Promo code "APP10" not found.', 200);
        }
        return RATE_PLAN_ROWS;
      });

      const result = await service.getRoomAvailabilityWithQuoteLiteV2(
        { ...availabilityParams, promo_code: 'APP10' },
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      expect(promoCallCodes()).toEqual([undefined, 'APP10']);
      expect(result.groups[0]['Deluxe Queen']).toContain(
        "This is the hotel's 'Weekday Savings' rate",
      );
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Cloudbeds refused the promo code'),
        expect.objectContaining({ promo_code: 'APP10' }),
      );
    });

    it.each([['5STAR'], ['APPPARTNER30'], ['Haven26']])(
      'a code the hotel does not allow (%s) is ignored: no promo call, quoted as without it',
      async (code) => {
        setHotelConfig(PROMO_ON);

        const result = await service.getRoomAvailabilityWithQuoteV2(
          { ...availabilityParams, promo_code: code },
          ASSISTANT_PHONE,
          ASSISTANT_PHONE,
        );

        expect(promoCallCodes()).toEqual([undefined]);
        expect(
          result.groups.every(
            (g) =>
              !g.rate_plan?.promo_code && !g.rate_plan?.promo_code_not_applied,
          ),
        ).toBe(true);
        expect(logger.info).toHaveBeenCalledWith(
          expect.stringContaining('promo code ignored'),
          expect.objectContaining({ promo_code: code }),
        );
      },
    );

    it('public rate plans on but no codes configured: the code is ignored', async () => {
      setHotelConfig(PUBLIC_RATE_PLANS_ON);

      await service.getRoomAvailabilityWithQuoteV2(
        { ...availabilityParams, promo_code: 'APP10' },
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      expect(promoCallCodes()).toEqual([undefined]);
    });

    it('switch off: the code is ignored and availability is priced exactly as before', async () => {
      setHotelConfig({
        rate_code_config: { promo_codes: ['APP10'] },
      });

      await service.getRoomAvailabilityWithQuoteV2(
        { ...availabilityParams, promo_code: 'APP10' },
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      expect(ratePlansSpy).not.toHaveBeenCalled();
      expect(getAvailableRoomTypesSpy).toHaveBeenCalledTimes(1);
      expect(getRateSpy).toHaveBeenCalledTimes(1);
    });

    describe('getQuote', () => {
      const kingQuoteRequest = {
        business_id: '320454',
        room_id: KING,
        check_in: CHECK_IN,
        check_out: CHECK_OUT,
        num_adults: 2,
        num_children: 0,
        hotel_id: 'hotel-uuid-1',
        caller_phone_num: ASSISTANT_PHONE,
        num_pets: 0,
      };

      it('allowed code: quotes the promo plan when lower and stores the code', async () => {
        setHotelConfig(PROMO_ON);

        const quote = await service.getQuote({
          ...kingQuoteRequest,
          promo_code: 'app10',
        });

        expect(quote).toEqual(
          expect.objectContaining({
            rate_id: '510',
            rate_code: 'Black & Gold',
            promo_code: 'APP10',
            base_rate: 358.2,
            total_amount: 394.02,
            standard_total: 398,
          }),
        );
      });

      it('allowed code: keeps the public plan, without a code, when it is lower', async () => {
        setHotelConfig(PROMO_ON);

        const quote = await service.getQuote({
          ...kingQuoteRequest,
          room_id: QUEEN,
          promo_code: 'APP10',
        });

        expect(quote.rate_id).toBe('200');
        expect(quote).not.toHaveProperty('promo_code');
      });

      it('without the code, or with one not allowed, the promo plan is out of reach even by name', async () => {
        setHotelConfig(PROMO_ON);

        const byName = await service.getQuote({
          ...kingQuoteRequest,
          rate_code: 'Black & Gold',
        });
        const otherCode = await service.getQuote({
          ...kingQuoteRequest,
          promo_code: 'EXPLORE40',
        });

        expect(byName.rate_id).toBe('110');
        expect(otherCode.rate_id).toBe('110');
        expect(promoCallCodes()).toEqual([undefined, undefined]);
      });
    });

    describe('booking', () => {
      const params = (reservation: ReservationDTO) => ({
        reservation,
        customer,
        quote: reservation.quote!,
      });

      it('re-checks the promo plan with the same code and sends roomRateID and promoCode', async () => {
        setHotelConfig(PROMO_ON);
        postReservationSpy.mockResolvedValue({
          reservationID: 'CB-1',
          grandTotal: 394.02,
          unassigned: [],
        } as never);

        await service.createReservation(params(king(blackAndGoldQuote())));

        expect(promoCallCodes()).toEqual(['APP10']);
        const payload = postReservationSpy.mock.calls[0][0];
        expect(payload.rooms).toEqual([
          { roomTypeID: KING, quantity: 1, roomRateID: '510' },
        ]);
        expect(payload.promoCode).toBe('APP10');
        expect(kpiStats()).not.toContain(KpiStat.PmsQuotedPriceMismatch);
      });

      it('a public plan booking sends no promoCode', async () => {
        setHotelConfig(PROMO_ON);

        await service.createReservation(
          params(buildRoom(weekdaySavingsQuote())),
        );

        expect(promoCallCodes()).toEqual([undefined]);
        expect(postReservationSpy.mock.calls[0][0]).not.toHaveProperty(
          'promoCode',
        );
      });

      it('refuses when the promo plan is no longer offered for the stay', async () => {
        setHotelConfig(PROMO_ON);
        withPromoRows([]);

        await expect(
          service.createReservation(params(king(blackAndGoldQuote()))),
        ).rejects.toThrow(RATE_PLAN_CHANGED_MESSAGE);
        expect(postReservationSpy).not.toHaveBeenCalled();
        expect(kpiStats()).toContain(KpiStat.CloudbedsRatePlanNoLongerOffered);
      });

      it('refuses, without booking, when Cloudbeds refuses the code at booking time', async () => {
        setHotelConfig(PROMO_ON);
        ratePlansSpy.mockRejectedValue(
          new CloudbedsAPIError('Promo code "APP10" not found.', 200),
        );

        await expect(
          service.createReservation(params(king(blackAndGoldQuote()))),
        ).rejects.toThrow(RATE_PLAN_CHANGED_MESSAGE);
        expect(postReservationSpy).not.toHaveBeenCalled();
        expect(kpiStats()).toContain(KpiStat.CloudbedsRatePlanNoLongerOffered);
      });

      it('refuses when the hotel no longer allows the quoted code', async () => {
        setHotelConfig(PUBLIC_RATE_PLANS_ON);

        await expect(
          service.createReservation(params(king(blackAndGoldQuote()))),
        ).rejects.toThrow(RATE_PLAN_CHANGED_MESSAGE);
        expect(ratePlansSpy).not.toHaveBeenCalled();
        expect(postReservationSpy).not.toHaveBeenCalled();
      });

      it('multi-room: every room on the code sends it once; a mixed booking sends only the rate ids', async () => {
        setHotelConfig(PROMO_ON);
        postReservationSpy.mockResolvedValue({
          reservationID: 'CB-1',
          grandTotal: 788.04,
          unassigned: [
            { subReservationID: 'CB-1', roomTypeID: KING },
            { subReservationID: 'CB-1-2', roomTypeID: KING },
          ],
        } as never);

        await service.createReservationsForBooking([
          king(blackAndGoldQuote(), { id: 'r1', booking_id: 'BK1_1' }),
          king(blackAndGoldQuote(), { id: 'r2', booking_id: 'BK1_2' }),
        ]);

        const allPromo = postReservationSpy.mock.calls[0][0];
        expect(allPromo.rooms).toEqual([
          { roomTypeID: KING, quantity: 2, roomRateID: '510' },
        ]);
        expect(allPromo.promoCode).toBe('APP10');

        postReservationSpy.mockResolvedValue({
          reservationID: 'CB-2',
          grandTotal: 691.35,
          unassigned: [
            { subReservationID: 'CB-2', roomTypeID: QUEEN },
            { subReservationID: 'CB-2-2', roomTypeID: KING },
          ],
        } as never);

        await service.createReservationsForBooking([
          buildRoom(weekdaySavingsQuote(), { id: 'r3', booking_id: 'BK2_1' }),
          king(blackAndGoldQuote(), { id: 'r4', booking_id: 'BK2_2' }),
        ]);

        const mixed = postReservationSpy.mock.calls[1][0];
        expect(mixed.rooms).toEqual([
          { roomTypeID: QUEEN, quantity: 1, roomRateID: '200' },
          { roomTypeID: KING, quantity: 1, roomRateID: '510' },
        ]);
        expect(mixed).not.toHaveProperty('promoCode');
      });
    });
  });
});
