/* global beforeEach, describe, expect, it, jest */
import { CloudbedsAPIError } from '@/cloudbeds/errors';
import { readCloudbedsBookedRates } from '@/cloudbeds/services/bookedRates';
import { CloudbedsReservationWithRateDetails } from '@/cloudbeds/types';
import { Hotel } from '@/models/Hotel';
import { PmsProvider } from '@/types/enums';

const hotel = {
  id: 'hotel-uuid-1',
  business_id: 'prop-123',
  pms_provider: PmsProvider.CLOUDBEDS,
} as unknown as Hotel;

const row = (
  reservationID: string,
  ratePlanNamePublic: string | null,
  total: number,
): CloudbedsReservationWithRateDetails => ({
  reservationID,
  status: 'confirmed',
  total,
  balance: total,
  balanceDetailed: { grandTotal: total, paid: 0 },
  rooms: [
    {
      roomTypeName: 'Skagen Sol King',
      rateID: '73951576916188',
      rateName: ratePlanNamePublic
        ? `Skagen Sol King (${ratePlanNamePublic})`
        : 'Skagen Sol King',
      ratePlanNamePublic,
    },
  ],
});

/** A promise that never settles: a dependency that doesn't answer. */
const never = () => new Promise<never>(() => undefined);

describe('readCloudbedsBookedRates', () => {
  const deps = {
    resolveCredentials: jest.fn(),
    getReservationsWithRateDetails: jest.fn(),
  };

  beforeEach(() => {
    deps.resolveCredentials.mockReset().mockResolvedValue({
      propertyID: 'prop-123',
      apiToken: 'cbat_test_token',
      hotelId: 'hotel-uuid-1',
    });
    deps.getReservationsWithRateDetails.mockReset();
  });

  it('reads every reservation in one call and maps each by its id', async () => {
    deps.getReservationsWithRateDetails.mockResolvedValue([
      row('7000000000001', 'Book Direct', 214.2),
      row('7000000000002', null, 238),
    ]);

    const rates = await readCloudbedsBookedRates(deps, hotel, [
      '7000000000001',
      ' 7000000000002 ',
      '7000000000001',
    ]);

    expect(deps.resolveCredentials).toHaveBeenCalledWith(hotel);
    expect(deps.getReservationsWithRateDetails).toHaveBeenCalledTimes(1);
    expect(deps.getReservationsWithRateDetails).toHaveBeenCalledWith(
      { propertyID: 'prop-123', reservationID: '7000000000001,7000000000002' },
      { apiToken: 'cbat_test_token', hotelId: 'hotel-uuid-1' },
    );
    expect(rates.get('7000000000001')).toEqual({
      ratePlans: ['Book Direct'],
      total: 214.2,
      paid: 0,
      balance: 214.2,
    });
    expect(rates.get('7000000000002')?.ratePlans).toEqual([null]);
  });

  it('leaves out reservations Cloudbeds did not return, or did not ask about', async () => {
    deps.getReservationsWithRateDetails.mockResolvedValue([
      row('7000000000009', 'Book Direct', 1),
    ]);

    const rates = await readCloudbedsBookedRates(deps, hotel, [
      '7000000000001',
      '7000000000002',
    ]);

    expect(rates.size).toBe(0);
  });

  it('asks nothing without ids', async () => {
    const rates = await readCloudbedsBookedRates(deps, hotel, ['', ' ']);

    expect(rates.size).toBe(0);
    expect(deps.resolveCredentials).not.toHaveBeenCalled();
    expect(deps.getReservationsWithRateDetails).not.toHaveBeenCalled();
  });

  it('throws when Cloudbeds or the credentials fail', async () => {
    deps.getReservationsWithRateDetails.mockRejectedValueOnce(
      new CloudbedsAPIError('Cloudbeds getReservationsWithRateDetails failed'),
    );
    await expect(
      readCloudbedsBookedRates(deps, hotel, ['7000000000001']),
    ).rejects.toThrow(CloudbedsAPIError);

    deps.resolveCredentials.mockRejectedValueOnce(
      new Error('integration disabled'),
    );
    await expect(
      readCloudbedsBookedRates(deps, hotel, ['7000000000001']),
    ).rejects.toThrow('integration disabled');
  });

  it.each([
    ['Cloudbeds', 'getReservationsWithRateDetails'],
    ['the credentials', 'resolveCredentials'],
  ] as const)(
    'throws when %s do not answer within the budget',
    async (_label, slow) => {
      deps[slow].mockImplementation(never);

      await expect(
        readCloudbedsBookedRates(deps, hotel, ['7000000000001'], 20),
      ).rejects.toThrow('no answer within 20ms');
    },
  );
});
