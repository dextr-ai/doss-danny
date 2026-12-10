/* global afterEach, beforeEach, describe, expect, it, jest */
const mockGet = jest.fn();

jest.mock('@/utils/httpClient', () => ({
  createHttpClient: jest.fn(() => ({
    get: mockGet,
    post: jest.fn(),
    put: jest.fn(),
    interceptors: {
      request: { use: jest.fn() },
      response: { use: jest.fn() },
    },
  })),
}));

jest.mock('@/services/hotel/hotelService', () => ({
  hotelService: {
    getHotelById: jest.fn(),
    getHotelByAssistantPhoneNumber: jest.fn(),
    getHotelByBusinessId: jest.fn(),
  },
}));

jest.mock('@/services/hotelConfiguration/hotelConfigurationService', () => ({
  hotelConfigurationService: {
    getHotelConfigurationByHotelId: jest.fn(),
    getExternalAuthConfigByHotelId: jest.fn(),
  },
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
import { CloudbedsRoomUnavailableError } from '@/cloudbeds/errors';
import { CloudbedsReservationService } from '@/cloudbeds/services/reservationService';
import { Customer } from '@/dtos/Customer';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { Quote } from '@/dtos/Quote';
import { Reservation as ReservationDTO } from '@/dtos/Reservation';
import { BadRequestError } from '@/errors/BadRequestError';
import { Hotel } from '@/models/Hotel';
import { PMSQuote } from '@/pms/types/Quote';
import { hotelService } from '@/services/hotel/hotelService';
import { hotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { Country, PaymentProvider } from '@/types/enums';
import { PetFeeStrategyType } from '@/types/petFeeStrategy';
import { encrypt } from '@/utils/encryption';
import logger from '@/utils/logger';
import marlo from './fixtures/marloCloudbeds.2026-11-17.json';

const ASSISTANT_PHONE = '+18055550100';
const PROPERTY_ID = '29996358426752';
// Tuesday and Wednesday nights, the stay in the fixture.
const CHECK_IN = '2026-11-17';
const CHECK_OUT = '2026-11-19';
const SKAGEN = '77471000662212';
const SKAGEN_BOOK_DIRECT = '86415584592019';
const SKAGEN_PAY_NOW = '82409659637943';
const NORDIC = '60070463615116';
const NORDIC_PAY_NOW = '64997243080857';
const PAW_PASS = '60954694586509';

const BOOK_DIRECT = 'Book Direct';
const PAY_NOW = 'Book Now, Pay Now - Non Refundable';

/**
 * What The Marlo's folios show: the 12% "*Lodging Tax 2024" Cloudbeds still
 * lists is never charged, and each tax line is rounded to the nearest cent.
 */
const MARLO_TAX_SETTINGS = {
  exclude_tax_fee_ids: ['tax:65422617657495'],
  tax_rounding: 'nearest',
};

/** The rate_code_config proposed for The Marlo. */
const MARLO_RATE_CODE_CONFIG = {
  public_rate_plans: true,
  include_rate_plans: [BOOK_DIRECT, PAY_NOW],
  quote_all_rate_plans: true,
  // As the config validator stores it.
  full_deposit: [PAY_NOW.toUpperCase()],
  ...MARLO_TAX_SETTINGS,
};

/** The Marlo's deposit policy today: card saved, nothing due at booking. */
const ZERO_DEPOSIT = {
  enabled: true,
  tiers: [
    { value: 0, max_nights: null, min_nights: 1, deposit_type: 'percentage' },
  ],
};

const MARLO_CONFIG = {
  rate_code_config: MARLO_RATE_CODE_CONFIG,
  initial_deposit_policy: ZERO_DEPOSIT,
  payment_configuration: { charge_at_booking: true },
};

const ROOM_CATALOG = [
  ['77471000662212', 'Skagen Sol King', 2],
  ['77459280396466', 'Haven Grove King', 2],
  ['60070463615116', 'Nordic Courtyard Queens', 4],
  ['77467350036633', 'Hygge Courtyard', 2],
  ['77428604625024', 'Skal Sanctuary King', 2],
].map(([roomTypeID, roomTypeName, maxGuests]) => ({
  propertyID: PROPERTY_ID,
  roomTypeID,
  roomTypeName,
  roomTypeNameShort: '',
  roomTypeDescription: '',
  maxGuests,
  adultsIncluded: 2,
  childrenIncluded: 0,
  roomsAvailable: 1,
}));

/** A decoy named like the search the code falls back to without cloudbeds_item_id. */
const PET_FEE_NAMED_ITEM = {
  ...marlo.petFeeItem,
  itemID: '111',
  name: 'Pet Fee',
  price: 99,
  grandTotal: 99,
};

function buildHotel(): Hotel {
  return {
    id: 'marlo-hotel-uuid',
    name: 'The Marlo Hotel',
    business_id: PROPERTY_ID,
    pms_provider: 'cloudbeds',
    assistant_phone_number: ASSISTANT_PHONE,
    country: Country.US,
    timezone: 'America/Los_Angeles',
    telegram_check_in_group_id: 'group-1',
    telegram_alerts_group_id: 'group-2',
    sms_number: ASSISTANT_PHONE,
    internal_phone_number: '+18055550101',
    url: 'https://hotel.test',
    address: '1 Test St',
    image_url: 'https://hotel.test/image.png',
    currency: '$',
    payment_provider: PaymentProvider.CLOUDBEDS_SDK,
    created_at: new Date(),
    updated_at: new Date(),
  };
}

const customer = {
  id: 'cust-uuid-1',
  hotel_id: 'marlo-hotel-uuid',
  phone_number: ASSISTANT_PHONE,
  first_name: 'Jane',
  last_name: 'Doe',
  email: 'jane@example.com',
  address: { postal_code: '93463', country: 'US' },
} as Customer;

describe('The Marlo named rate plans (rate_code_config.include_rate_plans / quote_all_rate_plans / full_deposit), on its Cloudbeds data', () => {
  let client: CloudbedsClient;
  let service: CloudbedsReservationService;
  let items: unknown[];
  let availableRoomTypes: unknown;
  let postReservationSpy: jest.SpyInstance;
  let postItemSpy: jest.SpyInstance;

  const setHotelConfig = (hotelConfig: Record<string, unknown> | null) =>
    (
      hotelConfigurationService.getHotelConfigurationByHotelId as jest.Mock
    ).mockResolvedValue(hotelConfig);

  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date('2026-11-11T18:00:00Z'),
      doNotFake: [
        'setTimeout',
        'clearTimeout',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'nextTick',
        'queueMicrotask',
      ],
    });
    items = [marlo.petFeeItem];
    availableRoomTypes = marlo.getAvailableRoomTypes;
    mockGet.mockReset();
    mockGet.mockImplementation(async (url: string) => {
      switch (url) {
        case '/getAvailableRoomTypes':
          return { data: availableRoomTypes };
        case '/getTaxesAndFees':
          return { data: marlo.getTaxesAndFees };
        case '/getItems':
          return { data: { success: true, data: items } };
        default:
          throw new Error(`unexpected GET ${url}`);
      }
    });

    client = new CloudbedsClient();
    service = new CloudbedsReservationService(client);
    jest
      .spyOn(client, 'getRoomTypesCatalog')
      .mockResolvedValue(ROOM_CATALOG as never);
    postReservationSpy = jest
      .spyOn(client, 'postReservation')
      .mockResolvedValue({
        reservationID: 'CB-1',
        grandTotal: null,
        unassigned: [],
      } as never);
    postItemSpy = jest
      .spyOn(client, 'postItem')
      .mockResolvedValue({ soldProductID: 'sp-1' } as never);

    (
      hotelService.getHotelByAssistantPhoneNumber as jest.Mock
    ).mockResolvedValue(buildHotel());
    (hotelService.getHotelById as jest.Mock).mockResolvedValue(buildHotel());
    (hotelService.getHotelByBusinessId as jest.Mock).mockResolvedValue(
      buildHotel(),
    );
    (
      hotelConfigurationService.getExternalAuthConfigByHotelId as jest.Mock
    ).mockResolvedValue({
      apiToken: encrypt('cbat_test_token'),
      disabledAt: null,
    });
    setHotelConfig(MARLO_CONFIG);
  });

  afterEach(() => {
    jest.useRealTimers();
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

  const quoteRequest = {
    business_id: PROPERTY_ID,
    room_id: SKAGEN,
    check_in: CHECK_IN,
    check_out: CHECK_OUT,
    num_adults: 2,
    num_children: 0,
    hotel_id: 'marlo-hotel-uuid',
    caller_phone_num: ASSISTANT_PHONE,
    num_pets: 0,
  };

  describe('availability', () => {
    it('lists Book Direct and Book Now, Pay Now for each room, each priced with taxes and fees, and nothing else', async () => {
      const result = await service.getRoomAvailabilityWithQuoteV2(
        availabilityParams,
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      expect(result.groups).toHaveLength(5);
      const skagen = result.groups.find((g) => g.room_id === SKAGEN)!;
      expect(
        skagen.rate_plan_options?.map((option) => [
          option.rate_plan.rate_code,
          option.rate_plan.rate_id,
          option.pricing.base_rate,
          option.pricing.total_amount,
          option.pricing.amountCharged,
        ]),
      ).toEqual([
        [PAY_NOW, SKAGEN_PAY_NOW, 190.4, 257.26, 257.26],
        [BOOK_DIRECT, SKAGEN_BOOK_DIRECT, 214.2, 284.39, 0],
      ]);
      // The cheapest option is also the group's own price, as for one plan.
      expect(skagen.rate_plan).toEqual({
        rate_id: SKAGEN_PAY_NOW,
        rate_code: PAY_NOW,
        standard_total: 238,
      });
      expect(skagen.pricing.total_amount).toBe(257.26);
      for (const group of result.groups) {
        expect(
          group.rate_plan_options?.map((option) => option.rate_plan.rate_code),
        ).toEqual([PAY_NOW, BOOK_DIRECT]);
      }
    });

    it("each rate's nights are its own Cloudbeds nightly rates, adding up to its base rate", async () => {
      const result = await service.getRoomAvailabilityWithQuoteV2(
        availabilityParams,
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      const skagen = result.groups.find((g) => g.room_id === SKAGEN)!;
      expect(
        skagen.rate_plan_options?.map((option) =>
          option.pricing.stay_dates.map((night) => [
            night.date,
            night.rate_amount,
          ]),
        ),
      ).toEqual([
        [
          ['2026-11-17', 95.2],
          ['2026-11-18', 95.2],
        ],
        [
          ['2026-11-17', 107.1],
          ['2026-11-18', 107.1],
        ],
      ]);
      for (const group of result.groups) {
        for (const { pricing } of group.rate_plan_options ?? []) {
          const nightsTotal = pricing.stay_dates.reduce(
            (sum, night) => sum + night.rate_amount,
            0,
          );
          expect(nightsTotal).toBeCloseTo(pricing.base_rate, 2);
        }
      }
    });

    it('the lite text the agent hears for 2 adults, Nov 17-19', async () => {
      const result = await service.getRoomAvailabilityWithQuoteLiteV2(
        availabilityParams,
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      expect(result.groups[0]).toEqual({
        'Skagen Sol King':
          "For 2 adults and 0 children, with check-in on Tuesday, 2026-11-17 and check-out on Thursday, 2026-11-19, the Skagen Sol King (room_id: 77471000662212) can be booked for 2 nights on these rates (standard rate $238.00 before taxes and fees): 'Book Now, Pay Now - Non Refundable': base rate $190.40 (per night before taxes and fees: Tuesday 2026-11-17 $95.20, Wednesday 2026-11-18 $95.20), taxes of $36.86, fees of $30.00, total of $257.26, initial deposit $257.26 (the full amount). 'Book Direct': base rate $214.20 (per night before taxes and fees: Tuesday 2026-11-17 $107.10, Wednesday 2026-11-18 $107.10), taxes of $40.19, fees of $30.00, total of $284.39, initial deposit $0.00. Send the chosen rate's name as rate_code to book it. Friday night in this stay: no. 2 units are available for these dates.",
      });
      expect(result.groups.map((group) => Object.keys(group)[0])).toEqual([
        'Skagen Sol King',
        'Haven Grove King',
        'Nordic Courtyard Queens',
        'Hygge Courtyard',
        'Skal Sanctuary King',
      ]);
    });

    it('the multi-room lite text lists the rates too', async () => {
      const result = await service.getMultiRoomAvailabilityWithQuoteLiteV2(
        { ...availabilityParams, people_per_room: {} } as never,
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      expect(result.groups[2]['Nordic Courtyard Queens']).toBe(
        "For room Nordic Courtyard Queens (room_id: 60070463615116), 3 units are available, with check-in on Tuesday, 2026-11-17 and check-out on Thursday, 2026-11-19, for 2 nights (prices shown are for one adult) on these rates (standard rate $298.00 before taxes and fees): 'Book Now, Pay Now - Non Refundable': base rate $238.40 (per night before taxes and fees: Tuesday 2026-11-17 $119.20, Wednesday 2026-11-18 $119.20), taxes of $43.58, fees of $30.00, total of $311.98, initial deposit $311.98 (the full amount). 'Book Direct': base rate $268.20 (per night before taxes and fees: Tuesday 2026-11-17 $134.10, Wednesday 2026-11-18 $134.10), taxes of $47.75, fees of $30.00, total of $345.95, initial deposit $0.00. Send the chosen rate's name as rate_code to book it. Friday night in this stay: no. The maximum occupancy of the room is 4 people. You cannot book beyond the 3 available units.",
      );
    });

    it('says nothing is available when Cloudbeds has no rooms (the Dec 12-14 read)', async () => {
      availableRoomTypes = marlo.getAvailableRoomTypesSoldOut;

      const result = await service.getRoomAvailabilityWithQuoteLiteV2(
        availabilityParams,
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      expect(result.groups).toEqual([]);
      expect(result.message).toContain('No rooms are available');
    });

    it('without quote_all_rate_plans, quotes the one cheapest included plan in the usual text', async () => {
      setHotelConfig({
        ...MARLO_CONFIG,
        rate_code_config: {
          public_rate_plans: true,
          include_rate_plans: [BOOK_DIRECT],
          ...MARLO_TAX_SETTINGS,
        },
      });

      const result = await service.getRoomAvailabilityWithQuoteLiteV2(
        availabilityParams,
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      const text = result.groups[0]['Skagen Sol King'];
      expect(text).toContain(
        "has a base rate of $214.20 for 2 nights, taxes of $40.19, fees of $30.00, and a total of $284.39. This is the hotel's 'Book Direct' rate (standard rate $238.00 before taxes and fees).",
      );
      expect(text).toContain(
        'The initial deposit to secure the reservation is $0.00.',
      );
      expect(text).not.toContain('rate_code');
    });

    it('a Gather-style config on the same data quotes the cheapest public plan exactly as before', async () => {
      setHotelConfig({
        rate_code_config: { public_rate_plans: true, promo_codes: ['APP10'] },
        payment_configuration: { charge_at_booking: true },
      });

      const result = await service.getRoomAvailabilityWithQuoteV2(
        availabilityParams,
        ASSISTANT_PHONE,
        ASSISTANT_PHONE,
      );

      const skagen = result.groups.find((g) => g.room_id === SKAGEN)!;
      expect(skagen).not.toHaveProperty('rate_plan_options');
      // The raw Cloudbeds name, as stored before.
      expect(skagen.rate_plan).toEqual({
        rate_id: SKAGEN_PAY_NOW,
        rate_code: 'Book Now, Pay Now  - Non Refundable',
        standard_total: 238,
      });
      // No deposit policy: the whole total is due, as before.
      expect(skagen.pricing.amountCharged).toBe(skagen.pricing.total_amount);
    });
  });

  describe('getQuote', () => {
    it('prices and returns the plan the guest chose, even when it is not the cheapest', async () => {
      const quote = await service.getQuote({
        ...quoteRequest,
        rate_code: 'book direct',
      });

      expect(quote).toEqual(
        expect.objectContaining({
          rate_id: SKAGEN_BOOK_DIRECT,
          rate_code: BOOK_DIRECT,
          base_rate: 214.2,
          total_amount: 284.39,
          amountCharged: 0,
          standard_total: 238,
        }),
      );
    });

    it('a full_deposit plan is due in full at booking, whatever the deposit policy', async () => {
      const quote = await service.getQuote({
        ...quoteRequest,
        rate_code: 'Book Now, Pay Now  - Non Refundable',
      });

      expect(quote).toEqual(
        expect.objectContaining({
          rate_id: SKAGEN_PAY_NOW,
          rate_code: PAY_NOW,
          total_amount: 257.26,
          amountCharged: 257.26,
        }),
      );
    });

    it('the full amount includes the pet fee', async () => {
      setHotelConfig({
        ...MARLO_CONFIG,
        pet_fee_configuration: {
          strategy: PetFeeStrategyType.PerNightPerPet,
          fee_amount: 51.3,
          max_pets_per_room: 2,
          cloudbeds_item_id: PAW_PASS,
        },
      });

      const quote = await service.getQuote({
        ...quoteRequest,
        num_pets: 1,
        rate_code: PAY_NOW,
      });

      // 257.26 + 51.30 x 2 nights x 1 pet
      expect(quote.total_amount).toBe(359.86);
      expect(quote.amountCharged).toBe(359.86);
      expect(quote.total_before_pet_fee).toBe(257.26);
    });

    it('refuses a plan that is not offered for the stay instead of switching plans', async () => {
      await expect(
        service.getQuote({
          ...quoteRequest,
          rate_code: 'Wine Country Trail Ride',
        }),
      ).rejects.toThrow(
        "The 'Wine Country Trail Ride' rate can't be booked for this room on these dates, so nothing was booked. Rates offered for this room and these dates: 'Book Now, Pay Now - Non Refundable', 'Book Direct'.",
      );
    });

    it('asks for the rate when none was sent', async () => {
      const quote = service.getQuote(quoteRequest);

      await expect(quote).rejects.toBeInstanceOf(BadRequestError);
      await expect(quote).rejects.toThrow(
        "This hotel offers more than one rate, so nothing was booked. Ask the guest which rate they want and send its name as rate_code. Rates offered for this room and these dates: 'Book Now, Pay Now - Non Refundable', 'Book Direct'.",
      );
    });

    it('refuses the chosen plan once Cloudbeds stops offering it, naming what is left', async () => {
      const rooms = marlo.getAvailableRoomTypes.data[0].propertyRooms;
      availableRoomTypes = {
        ...marlo.getAvailableRoomTypes,
        data: [
          {
            ...marlo.getAvailableRoomTypes.data[0],
            propertyRooms: rooms.filter(
              (room) => room.roomRateID !== SKAGEN_PAY_NOW,
            ),
          },
        ],
      };

      await expect(
        service.getQuote({ ...quoteRequest, rate_code: PAY_NOW }),
      ).rejects.toThrow(
        "Rates offered for this room and these dates: 'Book Direct'.",
      );
    });

    it('is unavailable as before when no plan can be booked', async () => {
      availableRoomTypes = marlo.getAvailableRoomTypesSoldOut;

      await expect(
        service.getQuote({ ...quoteRequest, rate_code: BOOK_DIRECT }),
      ).rejects.toBeInstanceOf(CloudbedsRoomUnavailableError);
    });
  });

  describe('createReservation', () => {
    const roomOn = (
      quote: PMSQuote,
      overrides: Partial<ReservationDTO> = {},
    ): ReservationDTO =>
      ({
        id: 'res-uuid-1',
        booking_id: 'BK12345',
        hotel_id: 'marlo-hotel-uuid',
        business_id: PROPERTY_ID,
        pms_provider: 'cloudbeds',
        room_id: Number(SKAGEN),
        room_type: 'Skagen Sol King',
        status: ReservationStatus.INACTIVE,
        check_in: new Date(CHECK_IN),
        check_out: new Date(CHECK_OUT),
        num_adults: 2,
        num_children: 0,
        num_pets: 0,
        phone_number: ASSISTANT_PHONE,
        customer,
        quote: {
          total_amount: quote.total_amount,
          amount_charged: quote.amountCharged,
          quote_object: quote,
        } as Quote,
        ...overrides,
      }) as ReservationDTO;

    const bookOn = (quote: PMSQuote, numPets = 0) => {
      const reservation = roomOn(quote, { num_pets: numPets });
      return service.createReservation({
        reservation,
        customer,
        quote: reservation.quote!,
      });
    };

    it('two rooms on the non-refundable plan are each due in full and booked on their own plan rate', async () => {
      const skagen = await service.getQuote({
        ...quoteRequest,
        rate_code: PAY_NOW,
      });
      const nordic = await service.getQuote({
        ...quoteRequest,
        room_id: NORDIC,
        rate_code: PAY_NOW,
      });
      expect(skagen.amountCharged).toBe(skagen.total_amount);
      expect(nordic.amountCharged).toBe(nordic.total_amount);
      postReservationSpy.mockResolvedValue({
        reservationID: 'CB-1',
        grandTotal: null,
        unassigned: [
          { subReservationID: 'CB-1', roomTypeID: SKAGEN },
          { subReservationID: 'CB-1-2', roomTypeID: NORDIC },
        ],
      } as never);

      await service.createReservationsForBooking([
        roomOn(skagen, { id: 'r1', booking_id: 'BK1_1' }),
        roomOn(nordic, {
          id: 'r2',
          booking_id: 'BK1_2',
          room_id: Number(NORDIC),
        }),
      ]);

      expect(postReservationSpy.mock.calls[0][0].rooms).toEqual([
        { roomTypeID: SKAGEN, quantity: 1, roomRateID: SKAGEN_PAY_NOW },
        { roomTypeID: NORDIC, quantity: 1, roomRateID: NORDIC_PAY_NOW },
      ]);
    });

    it('books the chosen plan on its roomRateID', async () => {
      const quote = await service.getQuote({
        ...quoteRequest,
        rate_code: BOOK_DIRECT,
      });

      await bookOn(quote);

      expect(postReservationSpy.mock.calls[0][0].rooms).toEqual([
        { roomTypeID: SKAGEN, quantity: 1, roomRateID: SKAGEN_BOOK_DIRECT },
      ]);
    });

    it('posts the configured pet fee item, nights x pets of it', async () => {
      setHotelConfig({
        ...MARLO_CONFIG,
        pet_fee_configuration: {
          strategy: PetFeeStrategyType.PerNightPerPet,
          fee_amount: 51.3,
          cloudbeds_item_id: PAW_PASS,
        },
      });
      const quote = await service.getQuote({
        ...quoteRequest,
        num_pets: 2,
        rate_code: BOOK_DIRECT,
      });

      await bookOn(quote, 2);

      expect(postItemSpy).toHaveBeenCalledWith(
        {
          propertyID: PROPERTY_ID,
          reservationID: 'CB-1',
          itemID: PAW_PASS,
          itemQuantity: 4,
        },
        expect.anything(),
      );
    });
  });

  describe('pet fee item (pet_fee_configuration.cloudbeds_item_id)', () => {
    const MARLO_PET_FEE = {
      strategy: PetFeeStrategyType.PerNightPerPet,
      fee_amount: 51.3,
      max_pets_per_room: 2,
    };

    const postPetFee = async ({
      nights,
      numPets,
    }: {
      nights: number;
      numPets: number;
    }) => {
      const checkOut = new Date(Date.UTC(2026, 10, 17 + nights))
        .toISOString()
        .slice(0, 10);
      const strategyFee = 51.3 * nights * numPets;
      await (
        service as unknown as {
          linkPetFeeToReservation: (args: unknown) => Promise<void>;
        }
      ).linkPetFeeToReservation({
        propertyID: PROPERTY_ID,
        reservationID: 'CB-1',
        numPets,
        checkIn: CHECK_IN,
        checkOut,
        roomTypeID: SKAGEN,
        quote: {
          base_rate: 200,
          taxes: 0,
          fees: strategyFee,
          total_amount: 200 + strategyFee,
          amount_charged: 0,
        },
        apiToken: 'cbat_test_token',
        hotelId: 'marlo-hotel-uuid',
        bookingId: 'BK12345',
      });
    };

    it.each([
      [1, 1, 1],
      [3, 1, 3],
      [7, 1, 7],
      [1, 2, 2],
      [3, 2, 6],
      [7, 2, 14],
    ])(
      '%i night(s), %i pet(s): posts the Paw Pass item %i times (fee 51.30 / item grand total 51.30)',
      async (nights, numPets, quantity) => {
        setHotelConfig({
          ...MARLO_CONFIG,
          pet_fee_configuration: {
            ...MARLO_PET_FEE,
            cloudbeds_item_id: PAW_PASS,
          },
        });

        await postPetFee({ nights, numPets });

        expect(postItemSpy).toHaveBeenCalledTimes(1);
        expect(postItemSpy.mock.calls[0][0]).toEqual({
          propertyID: PROPERTY_ID,
          reservationID: 'CB-1',
          itemID: PAW_PASS,
          itemQuantity: quantity,
        });
      },
    );

    it('uses the configured item over one named "Pet Fee"', async () => {
      items = [PET_FEE_NAMED_ITEM, marlo.petFeeItem];
      setHotelConfig({
        pet_fee_configuration: {
          ...MARLO_PET_FEE,
          cloudbeds_item_id: PAW_PASS,
        },
      });

      await postPetFee({ nights: 3, numPets: 1 });

      expect(postItemSpy.mock.calls[0][0]).toEqual(
        expect.objectContaining({ itemID: PAW_PASS, itemQuantity: 3 }),
      );
    });

    it('without cloudbeds_item_id, finds the item by name exactly as before', async () => {
      items = [marlo.petFeeItem, PET_FEE_NAMED_ITEM];
      setHotelConfig({
        pet_fee_configuration: { ...MARLO_PET_FEE, fee_amount: 99 },
      });

      await postPetFee({ nights: 2, numPets: 1 });

      expect(postItemSpy.mock.calls[0][0]).toEqual(
        expect.objectContaining({ itemID: '111', itemQuantity: 2 }),
      );
    });

    it("without cloudbeds_item_id, The Marlo's 'Paw Pass' is not found and nothing is posted, as today", async () => {
      setHotelConfig({ pet_fee_configuration: MARLO_PET_FEE });

      await postPetFee({ nights: 2, numPets: 1 });

      expect(postItemSpy).not.toHaveBeenCalled();
    });

    it('posts nothing, and warns, when the configured item is not in Cloudbeds', async () => {
      items = [PET_FEE_NAMED_ITEM];
      setHotelConfig({
        pet_fee_configuration: {
          ...MARLO_PET_FEE,
          cloudbeds_item_id: PAW_PASS,
        },
      });

      await postPetFee({ nights: 2, numPets: 1 });

      expect(postItemSpy).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'the configured pet fee item is not in Cloudbeds',
        ),
        expect.objectContaining({ cloudbeds_item_id: PAW_PASS }),
      );
    });
  });

  describe('taxes and fees match The Marlo folios (dateRanges, exclude_tax_fee_ids, tax_rounding)', () => {
    const SERVICE_FEE_ID = '195645528252589';

    /** One Book Direct row (and the default plan) with these nightly rates from `checkIn`. */
    const offerNights = (checkIn: string, nightlyRates: number[]) => {
      const nightsFrom = (rates: number[]) =>
        rates.map((rate, index) => ({
          date: new Date(Date.parse(`${checkIn}T00:00:00Z`) + index * 864e5)
            .toISOString()
            .slice(0, 10),
          rate,
        }));
      const row = (
        ratePlanNamePublic: string,
        roomRateID: string,
        rates: number[],
      ) => ({
        roomTypeID: SKAGEN,
        roomTypeName: 'Skagen Sol King',
        maxGuests: '2',
        adultsIncluded: '2',
        roomsAvailable: 2,
        roomRate: rates.reduce((sum, rate) => sum + rate, 0),
        roomRateID,
        ratePlanNamePublic,
        roomRateDetailed: nightsFrom(rates),
      });
      availableRoomTypes = {
        success: true,
        data: [
          {
            propertyID: PROPERTY_ID,
            propertyRooms: [
              row(
                'default',
                '1',
                nightlyRates.map((rate) => rate + 20),
              ),
              row('Book Direct ', '2', nightlyRates),
            ],
          },
        ],
      };
      const checkOut = nightsFrom([...nightlyRates, 0]).pop()!.date;
      return service.getQuote({
        ...quoteRequest,
        check_in: checkIn,
        check_out: checkOut,
        rate_code: BOOK_DIRECT,
      });
    };

    const taxesAndFees = (quote: PMSQuote) =>
      Math.round((quote.taxes + quote.fees) * 100) / 100;

    it.each([
      ['1 night', [239.4], 239.4, 53.62],
      ['1 night', [102.24], 102.24, 34.41],
      ['1 night', [75.32], 75.32, 30.64],
      ['3 nights', [62.22, 62.22, 62.22], 186.66, 86.43],
      ['2 nights', [246.35, 246.36], 492.71, 109.18],
    ])(
      '%s, room subtotal %s: taxes and fees %s, as on the folio',
      async (_nights, nightlyRates, subTotal, folioTaxesAndFees) => {
        const quote = await offerNights('2026-12-07', nightlyRates);

        expect(quote.base_rate).toBe(subTotal);
        // $15 Service Fee a night (its 2026-02-04 date range).
        expect(quote.fees).toBe(15 * nightlyRates.length);
        expect(taxesAndFees(quote)).toBe(folioTaxesAndFees);
      },
    );

    it("without tax_rounding, each line is truncated as before (53.61, not the folio's 53.62)", async () => {
      setHotelConfig({
        ...MARLO_CONFIG,
        rate_code_config: {
          ...MARLO_RATE_CODE_CONFIG,
          tax_rounding: undefined,
        },
      });

      expect(taxesAndFees(await offerNights('2026-12-07', [239.4]))).toBe(
        53.61,
      );
    });

    it('a stay across a date-range change pays each night its own amount', async () => {
      jest.setSystemTime(new Date('2026-01-20T18:00:00Z'));

      // Feb 2 and 3 at $10, Feb 4 at $15.
      const quote = await offerNights('2026-02-02', [100, 100, 100]);

      expect(quote.fees).toBe(35);
      // 14% of (300 + 35) = 46.90, plus $3 x 3 nights.
      expect(quote.taxes).toBe(55.9);
    });

    it('a fee id can be excluded too, and leaves the taxes that charged it', async () => {
      setHotelConfig({
        ...MARLO_CONFIG,
        rate_code_config: {
          ...MARLO_RATE_CODE_CONFIG,
          exclude_tax_fee_ids: ['tax:65422617657495', `fee:${SERVICE_FEE_ID}`],
        },
      });

      const quote = await offerNights('2026-12-07', [100]);

      expect(quote.fees).toBe(0);
      // 14% of 100, plus $3.
      expect(quote.taxes).toBe(17);
    });

    it('a tax and a fee sharing an id number are excluded separately', async () => {
      const taxes = marlo.getTaxesAndFees.data.map((taxOrFee) =>
        taxOrFee.name === 'Tourism Improvement'
          ? { ...taxOrFee, taxID: SERVICE_FEE_ID }
          : taxOrFee,
      );
      mockGet.mockImplementation(async (url: string) =>
        url === '/getTaxesAndFees'
          ? { data: { success: true, data: taxes } }
          : { data: availableRoomTypes },
      );
      const excluding = (ids: string[]) =>
        setHotelConfig({
          ...MARLO_CONFIG,
          rate_code_config: {
            ...MARLO_RATE_CODE_CONFIG,
            exclude_tax_fee_ids: ['tax:65422617657495', ...ids],
          },
        });

      excluding([`tax:${SERVICE_FEE_ID}`]);
      const withoutTourismTax = await offerNights('2026-12-07', [100]);
      excluding([`fee:${SERVICE_FEE_ID}`]);
      const withoutServiceFee = await offerNights('2026-12-07', [100]);

      // The $3 tax goes, the $15 fee stays: 14% of 115.
      expect([withoutTourismTax.taxes, withoutTourismTax.fees]).toEqual([
        16.1, 15,
      ]);
      // The $15 fee goes, the $3 tax stays: 14% of 100, plus $3.
      expect([withoutServiceFee.taxes, withoutServiceFee.fees]).toEqual([
        17, 0,
      ]);
    });

    it('a tax listed for products only is quoted once include_tax_fee_ids names it', async () => {
      const SALES_TAX_ID = '830198';
      const salesTax = {
        ...marlo.getTaxesAndFees.data.find(
          (taxOrFee) => taxOrFee.type === 'tax',
        )!,
        taxID: SALES_TAX_ID,
        name: 'Sales Tax',
        amount: '8.25',
        amountType: 'percentage',
        availableFor: ['product'],
        feesCharged: [],
        dateRanges: [],
      };
      mockGet.mockImplementation(async (url: string) =>
        url === '/getTaxesAndFees'
          ? {
              data: {
                success: true,
                data: [...marlo.getTaxesAndFees.data, salesTax],
              },
            }
          : { data: availableRoomTypes },
      );

      const withoutIt = await offerNights('2026-12-07', [100]);
      setHotelConfig({
        ...MARLO_CONFIG,
        rate_code_config: {
          ...MARLO_RATE_CODE_CONFIG,
          include_tax_fee_ids: [`tax:${SALES_TAX_ID}`],
        },
      });
      const withIt = await offerNights('2026-12-07', [100]);

      // Not named: products only, as before. Named: 8.25% of the $100 room.
      expect(withIt.fees).toBe(withoutIt.fees);
      expect(withIt.taxes).toBe(
        Math.round((withoutIt.taxes + 8.25) * 100) / 100,
      );
    });

    it('any hotel with dated amounts now gets them, even without the tax settings', async () => {
      setHotelConfig({
        ...MARLO_CONFIG,
        rate_code_config: {
          public_rate_plans: true,
          include_rate_plans: [BOOK_DIRECT, PAY_NOW],
          quote_all_rate_plans: true,
        },
      });

      const quote = await service.getQuote({
        ...quoteRequest,
        rate_code: BOOK_DIRECT,
      });

      // $15 a night; both lodging taxes, truncated: 25.70 + 34.18 + $6.
      expect(quote.fees).toBe(30);
      expect(quote.taxes).toBe(65.88);
      expect(quote.total_amount).toBe(310.08);
    });

    it('a Gather-style tax list (no dateRanges) and no tax settings price exactly as before', async () => {
      setHotelConfig({
        ...MARLO_CONFIG,
        rate_code_config: {
          public_rate_plans: true,
          include_rate_plans: [BOOK_DIRECT, PAY_NOW],
          quote_all_rate_plans: true,
        },
      });
      mockGet.mockImplementation(async (url: string) => {
        if (url === '/getTaxesAndFees') {
          return {
            data: {
              success: true,
              data: marlo.getTaxesAndFees.data.map((taxOrFee) => ({
                ...taxOrFee,
                dateRanges: [],
              })),
            },
          };
        }
        return { data: availableRoomTypes };
      });

      const quote = await service.getQuote({
        ...quoteRequest,
        rate_code: BOOK_DIRECT,
      });

      // The numbers this stay was quoted before dateRanges and the tax
      // settings existed: $10 a night, both lodging taxes, truncated.
      expect(quote.fees).toBe(20);
      expect(quote.taxes).toBe(64.48);
      expect(quote.total_amount).toBe(298.68);
    });
  });
});
