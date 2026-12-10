/* global beforeEach, describe, expect, it, jest */
jest.mock('@/mews/client/MewsClient', () => ({
  mewsClient: {
    getAllServices: jest.fn(),
    getReservations: jest.fn(),
    getRates: jest.fn(),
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

import { mewsClient } from '@/mews/client/MewsClient';
import { MewsReservationService } from '@/mews/services/reservationService';
import { Hotel } from '@/models/Hotel';
import { HotelService } from '@/services/hotel/hotelService';

const HOTEL = { id: 'hotel-1', timezone: 'Europe/Berlin' } as Hotel;
const STAY = {
  Id: 'stay',
  IsActive: true,
  Data: { Discriminator: 'Bookable', Value: { TimeUnitPeriod: 'Day' } },
};
const RATES = [
  { Id: 'rate-ff', ShortName: 'FF', Names: { 'de-DE': 'Fully Flexible' } },
  {
    Id: 'rate-ne',
    ShortName: 'NE',
    Names: { 'de-DE': 'Nicht Erstattbar ' },
  },
];

function makeService(): MewsReservationService {
  const hotelService = {
    getHotelById: jest.fn().mockResolvedValue(HOTEL),
  } as unknown as HotelService;
  return new MewsReservationService(hotelService);
}

describe('MewsReservationService.getBookedRates', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (mewsClient.getAllServices as jest.Mock).mockResolvedValue([STAY]);
    (mewsClient.getRates as jest.Mock).mockResolvedValue(RATES);
  });

  it("returns each reservation's rate by its Mews name and short code", async () => {
    (mewsClient.getReservations as jest.Mock).mockResolvedValue([
      { Id: 'res-1', RateId: 'rate-ne' },
      { Id: 'res-2', RateId: 'rate-ff' },
    ]);

    const rates = await makeService().getBookedRates(HOTEL, ['res-1', 'res-2']);

    expect(rates).toEqual(
      new Map([
        ['res-1', { ratePlans: ['Nicht Erstattbar '], rateCodes: ['NE'] }],
        ['res-2', { ratePlans: ['Fully Flexible'], rateCodes: ['FF'] }],
      ]),
    );
    expect(mewsClient.getReservations).toHaveBeenCalledWith(
      { ServiceIds: ['stay'], ReservationIds: ['res-1', 'res-2'] },
      expect.anything(),
    );
  });

  it('leaves out ratePlans when the rate is not an active Mews rate', async () => {
    (mewsClient.getReservations as jest.Mock).mockResolvedValue([
      { Id: 'res-1', RateId: 'rate-gone' },
    ]);

    const rates = await makeService().getBookedRates(HOTEL, ['res-1']);

    expect(rates.get('res-1')).toEqual({});
  });
});
