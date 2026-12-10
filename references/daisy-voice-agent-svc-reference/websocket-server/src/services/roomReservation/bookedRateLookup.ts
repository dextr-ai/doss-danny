import { Reservation as ReservationDTO } from '../../dtos/Reservation';
import { ReservationLookupSource } from '../../dtos/enum/ReservationLookupSource';
import { SessionType } from '../../dtos/enum/SessionType';
import { Hotel as HotelModel } from '../../models/Hotel';
import type { PMSServiceFactory } from '../../pms/PMSServiceFactory';
import { BookedRate } from '../../pms/types/IPMSReservationService';
import { PmsProvider } from '../../types/enums';
import { withTimeoutWithFallback } from '../../utils/async';
import logger from '../../utils/logger';
import type { HotelConfigurationService } from '../hotelConfiguration/hotelConfigurationService';

/** What a reservation lookup calls the property's base rate. */
export const STANDARD_RATE_NAME = 'Standard rate';

/** A lookup's read of booked rates runs on a live call, so it gets less time than the cancel guard. */
export const BOOKED_RATES_LOOKUP_TIMEOUT_MS = 2_500;

/** What a reservation lookup adds for a booking made outside Daisy, as far as the PMS reported it. */
export interface BookedRateLookupFields {
  /** The plan the rooms are booked on; the distinct names joined with "; " when the rooms differ. */
  booked_rate?: string;
  total?: number;
  paid?: number;
  balance?: number;
}

export interface BookedRateReadDeps {
  hotelConfigurationService: Pick<
    HotelConfigurationService,
    'getHotelConfigurationByHotelId'
  >;
  pmsServiceFactory: Pick<PMSServiceFactory, 'getReservationService'>;
}

export function bookedRateLookupFields(
  bookedRate: BookedRate | undefined,
): BookedRateLookupFields {
  if (!bookedRate) return {};
  const names = [
    ...new Set(
      (bookedRate.ratePlans ?? []).map((plan) => plan ?? STANDARD_RATE_NAME),
    ),
  ];
  const { total, paid, balance } = bookedRate;
  return {
    ...(names.length > 0 && { booked_rate: names.join('; ') }),
    ...(total !== undefined && { total }),
    ...(paid !== undefined && { paid }),
    ...(balance !== undefined && { balance }),
  };
}

/**
 * The rate and money of the Cloudbeds bookings made outside Daisy among a
 * reservation lookup's results, by Cloudbeds id, read in one PMS call
 * (`IPMSReservationService.getBookedRates`). Only for hotels with
 * `rate_code_config.full_deposit` plans; the hotel configuration read and
 * the PMS call share `timeoutMs`. Empty for other hotels and PMSs (no PMS
 * call), door-code lookups, and when the budget runs out or anything fails:
 * a lookup never fails for it.
 */
export async function readLookupBookedRates(
  deps: BookedRateReadDeps,
  hotel: HotelModel,
  reservations: ReservationDTO[],
  source?: ReservationLookupSource,
  timeoutMs: number = BOOKED_RATES_LOOKUP_TIMEOUT_MS,
): Promise<Map<string, BookedRate>> {
  const externalIds = reservations.flatMap((reservation) =>
    reservation.type === SessionType.EXTERNAL && reservation.external_id
      ? [reservation.external_id]
      : [],
  );
  if (
    hotel.pms_provider !== PmsProvider.CLOUDBEDS ||
    source === ReservationLookupSource.DOOR_CODE ||
    externalIds.length === 0
  ) {
    return new Map();
  }
  try {
    return await withTimeoutWithFallback(
      async (): Promise<Map<string, BookedRate>> => {
        const hotelConfig =
          await deps.hotelConfigurationService.getHotelConfigurationByHotelId(
            hotel.id,
          );
        if (!hotelConfig?.rate_code_config?.full_deposit?.length) {
          return new Map();
        }
        const pmsService = await deps.pmsServiceFactory.getReservationService(
          hotel.id,
        );
        return (
          (await pmsService.getBookedRates?.(hotel, externalIds, timeoutMs)) ??
          new Map()
        );
      },
      timeoutMs,
      new Map(),
      () => {
        logger.warn('getReservationDetails: booked rates timed out', {
          hotelId: hotel.id,
          timeoutMs,
        });
      },
    );
  } catch (error) {
    logger.warn('getReservationDetails: booked rates unavailable', {
      hotelId: hotel.id,
      reservations: externalIds.length,
      error: error instanceof Error ? error.message : String(error),
    });
    return new Map();
  }
}

/**
 * The rate a booking made outside Daisy is on, read from the hotel's PMS
 * (`IPMSReservationService.getBookedRates`, with its own budget) for the
 * cancel guard; undefined when the PMS can't report rates or doesn't return
 * the booking. Throws when the PMS can't be asked.
 */
export async function readBookedRate(
  deps: Pick<BookedRateReadDeps, 'pmsServiceFactory'>,
  reservation: ReservationDTO,
): Promise<BookedRate | undefined> {
  const { hotel, external_id: externalId } = reservation;
  if (!hotel || !externalId) return undefined;
  const pmsService = await deps.pmsServiceFactory.getReservationService(
    hotel.id,
  );
  const bookedRates = await pmsService.getBookedRates?.(
    hotel as unknown as HotelModel,
    [externalId],
  );
  return bookedRates?.get(externalId);
}
