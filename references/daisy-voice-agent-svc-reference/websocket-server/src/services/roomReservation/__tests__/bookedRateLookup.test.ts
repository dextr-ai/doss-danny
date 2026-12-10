/* global beforeEach, describe, expect, it, jest, setTimeout */
import { Reservation as ReservationDTO } from '@/dtos/Reservation';
import { SessionType } from '@/dtos/enum/SessionType';
import { Hotel } from '@/models/Hotel';
import { BookedRate } from '@/pms/types/IPMSReservationService';
import {
  readBookedRate,
  readLookupBookedRates,
} from '@/services/roomReservation/bookedRateLookup';
import { StubPmsReservationService } from '@/test/stubs/StubPmsReservationService';
import { PmsProvider } from '@/types/enums';

const marlo = {
  id: 'hotel-uuid-1',
  business_id: 'prop-123',
  pms_provider: PmsProvider.CLOUDBEDS,
} as unknown as Hotel;

const websiteBooking = (externalId: string) =>
  ({
    external_id: externalId,
    type: SessionType.EXTERNAL,
    hotel: marlo,
  }) as unknown as ReservationDTO;

/** A promise that never settles: a dependency that doesn't answer. */
const never = () => new Promise<never>(() => undefined);

describe('readLookupBookedRates', () => {
  let pms: StubPmsReservationService;
  let deps: {
    hotelConfigurationService: { getHotelConfigurationByHotelId: jest.Mock };
    pmsServiceFactory: { getReservationService: jest.Mock };
  };
  const rates = new Map<string, BookedRate>([
    ['7000000000001', { ratePlans: ['Book Direct'], total: 214.2 }],
  ]);

  beforeEach(() => {
    pms = new StubPmsReservationService();
    pms.getBookedRates.mockResolvedValue(rates);
    deps = {
      hotelConfigurationService: {
        getHotelConfigurationByHotelId: jest.fn().mockResolvedValue({
          rate_code_config: { full_deposit: ['BOOK NOW, PAY NOW'] },
        }),
      },
      pmsServiceFactory: {
        getReservationService: jest.fn().mockResolvedValue(pms),
      },
    };
  });

  it('reads the rates within the lookup budget at a hotel with full_deposit plans', async () => {
    await expect(
      readLookupBookedRates(deps, marlo, [websiteBooking('7000000000001')]),
    ).resolves.toBe(rates);
    expect(pms.getBookedRates).toHaveBeenCalledWith(
      marlo,
      ['7000000000001'],
      2_500,
    );
  });

  it('answers empty, without a PMS call, when the hotel configuration read runs out the budget', async () => {
    deps.hotelConfigurationService.getHotelConfigurationByHotelId.mockImplementation(
      never,
    );

    await expect(
      readLookupBookedRates(
        deps,
        marlo,
        [websiteBooking('7000000000001')],
        undefined,
        20,
      ),
    ).resolves.toEqual(new Map());
    expect(deps.pmsServiceFactory.getReservationService).not.toHaveBeenCalled();
  });

  it('answers empty when the configuration read and the PMS call together run out the budget', async () => {
    deps.hotelConfigurationService.getHotelConfigurationByHotelId.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ rate_code_config: { full_deposit: ['X'] } }),
            15,
          ),
        ),
    );
    pms.getBookedRates.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(rates), 15)),
    );

    await expect(
      readLookupBookedRates(
        deps,
        marlo,
        [websiteBooking('7000000000001')],
        undefined,
        20,
      ),
    ).resolves.toEqual(new Map());
  });

  it('answers empty when the PMS call fails', async () => {
    pms.getBookedRates.mockRejectedValue(new Error('Cloudbeds 500'));

    await expect(
      readLookupBookedRates(deps, marlo, [websiteBooking('7000000000001')]),
    ).resolves.toEqual(new Map());
  });
});

describe('readBookedRate', () => {
  it("returns the booking's own rate, read with the PMS's default budget", async () => {
    const pms = new StubPmsReservationService();
    pms.getBookedRates.mockResolvedValue(
      new Map<string, BookedRate>([
        ['7000000000001', { ratePlans: ['Book Direct'] }],
      ]),
    );
    const pmsServiceFactory = {
      getReservationService: jest.fn().mockResolvedValue(pms),
    };

    await expect(
      readBookedRate({ pmsServiceFactory }, websiteBooking('7000000000001')),
    ).resolves.toEqual({ ratePlans: ['Book Direct'] });
    expect(pms.getBookedRates).toHaveBeenCalledWith(marlo, ['7000000000001']);

    await expect(
      readBookedRate({ pmsServiceFactory }, websiteBooking('')),
    ).resolves.toBeUndefined();
  });
});
