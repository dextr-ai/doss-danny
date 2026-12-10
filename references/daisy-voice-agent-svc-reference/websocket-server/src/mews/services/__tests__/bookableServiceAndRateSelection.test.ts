jest.mock('@/mews/client/MewsClient', () => ({
  mewsClient: {
    getAllServices: jest.fn(),
    getResourceCategories: jest.fn(),
    getAvailability: jest.fn(),
    getRates: jest.fn(),
    getRestrictions: jest.fn(),
    getRatePricing: jest.fn(),
    getAgeCategories: jest.fn(),
  },
}));

jest.mock('@/config', () => ({
  __esModule: true,
  default: {
    ...jest.requireActual('@/config').default,
    MEWS_CLIENT_TOKEN: 'ct',
    MEWS_CLIENT: 'Test 1.0.0',
  },
}));

jest.mock('@/mews/services/tokenService', () => ({
  mewsTokenService: {
    getActiveToken: jest.fn().mockResolvedValue('at'),
    resolveEnterpriseId: jest.fn().mockResolvedValue(undefined),
  },
}));

jest.mock('@/services/hotelConfiguration/hotelConfigurationService', () => ({
  hotelConfigurationService: {
    getHotelConfigurationByHotelId: jest.fn().mockResolvedValue(null),
  },
}));

import { mewsClient } from '@/mews/client/MewsClient';
import { MewsReservationService } from '@/mews/services/reservationService';
import { MewsRate, MewsService } from '@/mews/types';
import { Hotel } from '@/models/Hotel';
import { HotelService } from '@/services/hotel/hotelService';

const HOTEL_ID = 'hotel-1';
const STAY_SERVICE_ID = 'service-stay';
const HOURLY_SERVICE_ID = 'service-restaurant';
const CATEGORY_ID = 'category-double';

const UTC_ANCHOR = (() => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
})();

function isoDate(offsetDays: number): string {
  const d = new Date(UTC_ANCHOR);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

const CHECK_IN = isoDate(30);
const CHECK_OUT = isoDate(32);

function buildService(
  id: string,
  timeUnitPeriod?: string,
  overrides: Partial<MewsService> = {},
): MewsService {
  return {
    Id: id,
    EnterpriseId: 'enterprise-1',
    IsActive: true,
    Names: { 'en-US': id },
    Data: {
      Discriminator: 'Bookable',
      Value: timeUnitPeriod ? { TimeUnitPeriod: timeUnitPeriod } : {},
    },
    ...overrides,
  } as MewsService;
}

function buildRate(overrides: Partial<MewsRate>): MewsRate {
  return {
    Id: 'rate',
    ServiceId: STAY_SERVICE_ID,
    GroupId: 'group-1',
    IsActive: true,
    IsEnabled: true,
    IsPublic: true,
    IsDefault: false,
    Names: { 'en-US': 'Rate' },
    ...overrides,
  } as MewsRate;
}

function makeService(): MewsReservationService {
  const hotel = {
    id: HOTEL_ID,
    timezone: 'UTC',
    assistant_phone_number: '+15550000001',
  } as Hotel;
  const hotelService = {
    getHotelById: jest.fn().mockResolvedValue(hotel),
    getHotelByAssistantPhoneNumber: jest.fn().mockResolvedValue(hotel),
    getHotelByBusinessId: jest.fn().mockResolvedValue(hotel),
  } as unknown as HotelService;
  return new MewsReservationService(hotelService);
}

const NON_REFUNDABLE = buildRate({
  Id: 'rate-nonref-uuid',
  ShortName: 'NE',
  Names: { 'en-US': 'Non refundable' },
});
const FLEXIBLE = buildRate({
  Id: 'rate-flex-uuid',
  ShortName: 'FF',
  IsDefault: true,
  Names: { 'en-US': 'Fully Flexible' },
});
const PRIVATE_RATE = buildRate({
  Id: 'rate-private-uuid',
  ShortName: 'OTA',
  IsPublic: false,
  Names: { 'en-US': 'OTA' },
});

beforeEach(() => {
  jest.clearAllMocks();

  (mewsClient.getAllServices as jest.Mock).mockResolvedValue([
    buildService(STAY_SERVICE_ID, 'Day'),
    buildService(HOURLY_SERVICE_ID, 'Hour'),
    buildService('service-legacy'),
    buildService('service-inactive', 'Day', { IsActive: false }),
    {
      ...buildService('service-extras'),
      Data: { Discriminator: 'Additional' },
    },
  ]);
  (mewsClient.getResourceCategories as jest.Mock).mockResolvedValue([
    {
      Id: CATEGORY_ID,
      ServiceId: STAY_SERVICE_ID,
      IsActive: true,
      Type: 'Room',
      Names: { 'en-US': 'Double' },
      ShortNames: {},
      Descriptions: {},
      Ordering: 0,
      Capacity: 2,
      ExtraCapacity: 0,
      ExternalIdentifier: null,
    },
  ]);
  (mewsClient.getAvailability as jest.Mock).mockResolvedValue({
    TimeUnitStartsUtc: [],
    ResourceCategoryAvailabilities: [],
  });
  (mewsClient.getRates as jest.Mock).mockResolvedValue([
    NON_REFUNDABLE,
    PRIVATE_RATE,
    FLEXIBLE,
  ]);
  (mewsClient.getAgeCategories as jest.Mock).mockResolvedValue([]);
  (mewsClient.getRatePricing as jest.Mock).mockResolvedValue({
    Currency: 'EUR',
    TimeUnitStartsUtc: [],
    BaseAmountPrices: [],
    CategoryPrices: [
      {
        CategoryId: CATEGORY_ID,
        AmountPrices: [
          { Currency: 'EUR', NetValue: 100, GrossValue: 119, TaxValues: [] },
          { Currency: 'EUR', NetValue: 100, GrossValue: 119, TaxValues: [] },
        ],
      },
    ],
  });
  (mewsClient.getRestrictions as jest.Mock).mockResolvedValue([]);
});

describe('bookable services', () => {
  it('only scopes Mews calls to active Day-unit services', async () => {
    await makeService().getRoomsInfo('enterprise-1', undefined, undefined);

    const dayServiceIds = [STAY_SERVICE_ID, 'service-legacy'];
    expect(mewsClient.getResourceCategories).toHaveBeenCalledWith(
      dayServiceIds,
      expect.anything(),
    );
  });

  it('keeps hourly services out of availability, restrictions and rates', async () => {
    await makeService().getRoomAvailabilityWithQuote(
      {
        start_date: CHECK_IN,
        end_date: CHECK_OUT,
        num_adults: 2,
        num_children: 0,
      } as never,
      '+15551112222',
      '+15550000001',
    );

    const availabilityServiceIds = (
      mewsClient.getAvailability as jest.Mock
    ).mock.calls.map(([params]) => params.serviceId);
    expect(availabilityServiceIds).not.toContain(HOURLY_SERVICE_ID);
    expect(availabilityServiceIds).toEqual(
      expect.arrayContaining([STAY_SERVICE_ID]),
    );

    expect(mewsClient.getRestrictions).toHaveBeenCalledWith(
      expect.objectContaining({
        serviceIds: [STAY_SERVICE_ID, 'service-legacy'],
      }),
      expect.anything(),
    );
    expect(mewsClient.getRates).toHaveBeenCalledWith(
      [STAY_SERVICE_ID, 'service-legacy'],
      expect.anything(),
    );
  });
});

describe('getQuote rate selection', () => {
  const quoteWith = (rate_code?: string) =>
    makeService().getQuote({
      business_id: 'enterprise-1',
      hotel_id: HOTEL_ID,
      room_id: CATEGORY_ID,
      check_in: CHECK_IN,
      check_out: CHECK_OUT,
      num_adults: 2,
      num_children: 0,
      num_pets: 0,
      rate_code,
    } as never);

  it('quotes the default public rate when no rate_code is given', async () => {
    const quote = await quoteWith();
    expect(quote.rate_id).toBe(FLEXIBLE.Id);
  });

  it('quotes the rate a persisted rate_code points at', async () => {
    const quote = await quoteWith(PRIVATE_RATE.Id);
    expect(quote.rate_id).toBe(PRIVATE_RATE.Id);
  });
});
