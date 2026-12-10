import {
  isFullDepositRatePlan,
  ratePlanDisplayName,
} from '../../cloudbeds/utils/selectPublicRatePlan';
import { Reservation as ReservationDTO } from '../../dtos/Reservation';
import { ReservationStatus } from '../../dtos/enum/ReservationStatus';
import { SessionType } from '../../dtos/enum/SessionType';
import { BadRequestError } from '../../errors/BadRequestError';
import { BookedRate } from '../../pms/types/IPMSReservationService';
import { PmsProvider } from '../../types/enums';
import { RateCodeConfig } from '../../types/hotelConfiguration';
import { KpiStat, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { HotelConfigurationService } from '../hotelConfiguration/hotelConfigurationService';

/** What the guest asked Daisy to do to the booking. */
export type GuestBookingChange = 'cancel' | 'modify';

type GuardedReservation = Pick<ReservationDTO, 'status' | 'rate_code'> &
  Partial<Pick<ReservationDTO, 'type' | 'external_id'>> & {
    hotel?: Pick<
      NonNullable<ReservationDTO['hotel']>,
      'id' | 'pms_provider'
    > | null;
  };

/**
 * Reads the rate a booking is on from its PMS; undefined when the PMS doesn't
 * return the booking. Throws when the PMS can't be asked.
 */
export type BookedRateReader = () => Promise<BookedRate | undefined>;

/**
 * The refusal for a guest cancelling or changing a booking on one of the
 * hotel's `rate_code_config.full_deposit` plans (paid in full when booked,
 * non-refundable), else null. A cancel is refused once the booking is active,
 * since an unpaid one can still be dropped; a change is refused in any state,
 * since re-pricing it would lose the full-charge basis. The caller checks the
 * hotel's PMS is guarded.
 */
export function nonRefundableRatePlanRefusal(
  reservation: GuardedReservation,
  rateCodeConfig: RateCodeConfig | null | undefined,
  change: GuestBookingChange,
  rateCode?: string | null,
): string | null {
  const fullDeposit = rateCodeConfig?.full_deposit;
  if (
    (change === 'cancel' && reservation.status !== ReservationStatus.ACTIVE) ||
    !(
      isFullDepositRatePlan(fullDeposit, reservation.rate_code) ||
      isFullDepositRatePlan(fullDeposit, rateCode)
    )
  ) {
    return null;
  }
  const done = change === 'cancel' ? 'cancelled' : 'changed';
  const rateName = reservation.rate_code || rateCode || '';
  return `This booking is on a non-refundable rate ('${ratePlanDisplayName(rateName)}'), so it can't be ${done} here; the manager handles changes.`;
}

/** The refusal when the plan of a booking read from the PMS couldn't be read at a hotel with `full_deposit` plans. */
export function unconfirmedRatePlanRefusal(change: GuestBookingChange): string {
  const done = change === 'cancel' ? 'cancelled' : 'changed';
  return `This booking's rate couldn't be confirmed, so it can't be ${done} here; the manager handles changes.`;
}

/**
 * {@link nonRefundableRatePlanRefusal} for a booking whose `rate_code` isn't a
 * plan name (a Cloudbeds booking made outside Daisy, or any Mews booking): the
 * plan of each of its rooms is read from the PMS, only when the hotel has
 * `full_deposit` plans. When it can't be read, the guest is refused
 * ({@link unconfirmedRatePlanRefusal}) rather than risk cancelling a
 * non-refundable booking.
 */
async function bookedRatePlanRefusal(
  reservation: GuardedReservation,
  rateCodeConfig: RateCodeConfig | null | undefined,
  change: GuestBookingChange,
  readBookedRate: BookedRateReader | undefined,
): Promise<string | null> {
  if (
    !rateCodeConfig?.full_deposit?.length ||
    (change === 'cancel' && reservation.status !== ReservationStatus.ACTIVE)
  ) {
    return null;
  }
  let bookedRate: BookedRate | undefined;
  try {
    bookedRate = await readBookedRate?.();
  } catch (error) {
    logger.warn('assertGuestMayChangeRatePlanBooking: booked rate unreadable', {
      hotelId: reservation.hotel?.id,
      externalId: reservation.external_id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  const ratePlans = bookedRate?.ratePlans;
  if (!ratePlans) {
    logger.warn(
      'assertGuestMayChangeRatePlanBooking: refused, booked rate unknown',
      { hotelId: reservation.hotel?.id, externalId: reservation.external_id },
    );
    return unconfirmedRatePlanRefusal(change);
  }
  for (const [room, ratePlan] of ratePlans.entries()) {
    const refusal = nonRefundableRatePlanRefusal(
      { ...reservation, rate_code: ratePlan },
      rateCodeConfig,
      change,
      bookedRate?.rateCodes?.[room],
    );
    if (refusal) return refusal;
  }
  return null;
}

/**
 * Throws {@link nonRefundableRatePlanRefusal}'s message, reading the hotel's
 * configuration only for a Cloudbeds booking that has a rate plan or was made
 * outside Daisy, or for a Mews booking. For the latter two, `readBookedRate` is
 * asked only when the hotel has `full_deposit` plans ({@link bookedRatePlanRefusal}).
 */
export async function assertGuestMayChangeRatePlanBooking(
  reservation: GuardedReservation,
  hotelConfigurationService: Pick<
    HotelConfigurationService,
    'getHotelConfigurationByHotelId'
  >,
  change: GuestBookingChange,
  readBookedRate?: BookedRateReader,
): Promise<void> {
  const hotel = reservation.hotel;
  // A Mews booking's stored rate_code is a short code or rate id, not the
  // rate's name the hotel lists, so its rate is always read from Mews.
  const readFromPms =
    reservation.type === SessionType.EXTERNAL ||
    hotel?.pms_provider === PmsProvider.MEWS;
  if (
    (hotel?.pms_provider !== PmsProvider.CLOUDBEDS &&
      hotel?.pms_provider !== PmsProvider.MEWS) ||
    (!readFromPms && !reservation.rate_code)
  ) {
    return;
  }
  const hotelConfig =
    await hotelConfigurationService.getHotelConfigurationByHotelId(hotel.id);
  const rateCodeConfig = hotelConfig?.rate_code_config;
  const refusal = readFromPms
    ? await bookedRatePlanRefusal(
        reservation,
        rateCodeConfig,
        change,
        readBookedRate,
      )
    : nonRefundableRatePlanRefusal(reservation, rateCodeConfig, change);
  if (rateCodeConfig?.full_deposit?.length) {
    logKpi({
      stat: !refusal
        ? KpiStat.PmsBookingNonRefundableGuardAllowed
        : refusal === unconfirmedRatePlanRefusal(change)
          ? KpiStat.PmsBookingNonRefundableGuardUnconfirmed
          : KpiStat.PmsBookingNonRefundableGuardRefused,
      value: 1,
      contextName: 'assertGuestMayChangeRatePlanBooking',
      contextId: reservation.external_id,
    });
  }
  if (refusal) throw new BadRequestError(refusal);
}
