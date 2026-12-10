import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';
import { Reservation as ReservationDTO } from '../../dtos/Reservation';
import { phoneMatchKey } from '../../lockbox/matching/callerMatch';
import { Hotel } from '../../models/Hotel';
import { HotelConfiguration } from '../../models/HotelConfiguration';
import pmsServiceFactory, {
  PMSServiceFactory,
} from '../../pms/PMSServiceFactory';
import {
  PhoneStay,
  StayHistoryRequest,
} from '../../pms/types/IPMSReservationService';
import {
  LOYAL_GUEST_DEFAULT_MIN_STAYS,
  LOYAL_GUEST_MAX_MIN_STAYS,
  LoyalGuestConfiguration,
  MAX_SISTER_PROPERTIES,
} from '../../types/hotelConfiguration';
import { withTimeoutWithFallback } from '../../utils/async';
import { KpiStat, KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { maskDigits } from '../../utils/maskContact';
import { createKeyedSingleFlightRunner } from '../../utils/single-flight';
import { callForwardingConfigurationOf } from '../escalation/emergencyPhoneAlertService';
import { hotelService, HotelService } from '../hotel/hotelService';

dayjs.extend(utc);
dayjs.extend(timezone);

/**
 * Each hotel's PMS gets this long to list the caller's stays, and each stay
 * read for the last stay this long again. A slower hotel is left out; when
 * no hotel answers, the caller is "not found" and the agent carries on as
 * for any caller.
 */
const LOYAL_GUEST_LOOKUP_TIMEOUT_MS = 4000;
/**
 * A hotel's PMS is asked to stop this much before that hotel's time limit
 * (at most a quarter of it), so the stays it found by then still come back
 * in time instead of the whole hotel being left out.
 */
const LOYAL_GUEST_PMS_MARGIN_MS = 500;
/** A caller's stays are reused for this long, for the same hotel and settings. */
export const LOYAL_GUEST_CACHE_TTL_MS = 10 * 60 * 1000;
/**
 * A count with a hotel or a search missing is reused only this long, so a
 * caller's repeat calls don't search every hotel again while Cloudbeds is
 * slow or rate-limiting, but a full count replaces it soon.
 */
export const LOYAL_GUEST_INCOMPLETE_CACHE_TTL_MS = 2 * 60 * 1000;
/** Bounds the in-memory cache; the oldest entries go first. */
const LOYAL_GUEST_CACHE_MAX_ENTRIES = 2000;
/**
 * Stays at this hotel listed without dates (the PMS couldn't list them with
 * their dates) are read one by one for the last stay, at most this many,
 * most recently changed first.
 */
export const LAST_STAY_READS = 5;

const FIRST_NAME_MAX = 40;

/**
 * The caller's most recent completed stay at this hotel, as little as "same
 * room as last time" needs: its room type. No dates, room or hotel are given,
 * since the caller is known only by caller ID, which can be faked.
 */
export interface LastStay {
  /** Null when the PMS gave no room type name. */
  room_type: string | null;
}

type CountedResult = {
  /** The caller's number has at least one stay. */
  found: boolean;
  is_loyal: boolean;
  /** Only for a loyal guest, and only when every stay gives the same first name. */
  first_name: string | null;
  stay_count: number;
  threshold: number;
  /**
   * Only when asked for, on a call. Null: no completed stay at this hotel
   * could be read, or the number's stays aren't all under one first name (a
   * shared phone).
   */
  last_stay?: LastStay | null;
};

export type LoyalGuestResult =
  /** The hotel hasn't switched it on, or its PMS can't list stays by phone. */
  | { found: false; is_loyal: false; disabled: true }
  /**
   * The stays couldn't be counted: no caller phone number (web chat, email,
   * a hidden caller ID), or no hotel's PMS answered in time.
   */
  | { found: false; is_loyal: false }
  | CountedResult;

export interface LoyalGuestRequest {
  /**
   * The caller ID of a call, or the number a text came from, as Daisy holds
   * it. Absent for channels without one (web chat, email).
   */
  callerNumber?: string;
  /**
   * Also find the room type of the caller's most recent completed stay at
   * this hotel ("same room as last time"). The controller asks only on calls.
   */
  includeLastStay?: boolean;
}

/** A counted stay, with the hotel it was found at. */
type CountedStay = PhoneStay & { hotel: Hotel };

interface StayHistory {
  stayCount: number;
  /** The first name every stay agrees on; null when any stay has no usable name or two differ. */
  firstName: string | null;
  /** Every stay is under the same usable first name (or there is only one stay). */
  oneGuest: boolean;
  /** Each counted stay once, dated ones by check-out, newest first. */
  stays: CountedStay[];
  /** Kept once found, so a second ask reads nothing again. */
  lastStay?: LastStay;
}

type HotelSearch =
  | { status: 'searched'; hotel: Hotel; stays: PhoneStay[]; complete: boolean }
  | { status: 'unsupported' }
  | { status: 'failed' };

const DISABLED: LoyalGuestResult = {
  found: false,
  is_loyal: false,
  disabled: true,
};
const NOT_COUNTED: LoyalGuestResult = { found: false, is_loyal: false };
const UNSUPPORTED: HotelSearch = { status: 'unsupported' };
const FAILED: HotelSearch = { status: 'failed' };

function errorMessage(error: unknown): string {
  return maskDigits(error instanceof Error ? error.message : String(error));
}

/** `call_forwarding_configuration.loyal_guest`, read defensively. */
function loyalGuestConfigOf(
  configuration: HotelConfiguration | null,
): LoyalGuestConfiguration | null {
  const loyalGuest = callForwardingConfigurationOf(configuration)?.loyal_guest;
  return loyalGuest && typeof loyalGuest === 'object' ? loyalGuest : null;
}

function minStaysOf(settings: LoyalGuestConfiguration): number {
  const minStays = settings.min_stays;
  return typeof minStays === 'number' &&
    Number.isInteger(minStays) &&
    minStays >= 1 &&
    minStays <= LOYAL_GUEST_MAX_MIN_STAYS
    ? minStays
    : LOYAL_GUEST_DEFAULT_MIN_STAYS;
}

/** The sister hotels' ids, each once, without this hotel's own. */
function sisterHotelIdsOf(
  hotel: Hotel,
  settings: LoyalGuestConfiguration,
): string[] {
  const configured = Array.isArray(settings.sister_hotel_ids)
    ? settings.sister_hotel_ids
    : [];
  const ownId = hotel.id.toLowerCase();
  const ids = configured
    .map((id) =>
      String(id ?? '')
        .trim()
        .toLowerCase(),
    )
    .filter((id) => id && id !== ownId);
  return [...new Set(ids)].slice(0, MAX_SISTER_PROPERTIES);
}

/**
 * A first name as the agent may say it: the first word only, letters (with
 * an inner apostrophe, hyphen or dot) and at least 2 of them; an all-caps or
 * all-lowercase name is capitalized. Anything else is no name.
 */
export function displayFirstName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const first = raw.trim().split(/\s+/)[0] ?? '';
  if (first.length > FIRST_NAME_MAX) return null;
  if (!/^\p{L}+(?:['’.-]\p{L}+)*\.?$/u.test(first)) return null;
  if (first.replace(/[^\p{L}]/gu, '').length < 2) return null;
  const oneCase =
    first === first.toUpperCase() || first === first.toLowerCase();
  return oneCase
    ? first
        .toLowerCase()
        .replace(
          /(^|['’.-])(\p{L})/gu,
          (_m, sep: string, letter: string) => `${sep}${letter.toUpperCase()}`,
        )
    : first;
}

/** Newest first: by check-out date when both are dated (dated before undated), then by last change. */
function byRecency(a: CountedStay, b: CountedStay): number {
  if (a.checkOut && b.checkOut && a.checkOut !== b.checkOut) {
    return b.checkOut.localeCompare(a.checkOut);
  }
  if (Boolean(a.checkOut) !== Boolean(b.checkOut)) return a.checkOut ? -1 : 1;
  return b.modifiedAt.localeCompare(a.modifiedAt);
}

/**
 * Counts the caller's stays across the hotels searched: one per reservation
 * (a reservation found by several searches counts once, keeping the copy
 * with its dates), and only as main guest. The first name is given only when
 * every stay has a usable one and they all agree, so a family sharing a
 * number is never greeted by the wrong name, and a stay with no usable name
 * can't vouch for the others.
 */
function countStays(
  searches: { hotel: Hotel; stays: PhoneStay[] }[],
): StayHistory {
  const byReservation = new Map<string, CountedStay>();
  for (const { hotel, stays } of searches) {
    for (const stay of stays) {
      if (!stay.reservationId || !stay.isMainGuest) continue;
      const key = `${hotel.id}|${stay.reservationId}`;
      const known = byReservation.get(key);
      if (!known || (!known.checkOut && stay.checkOut)) {
        byReservation.set(key, {
          ...stay,
          firstName: stay.firstName ?? known?.firstName ?? null,
          hotel,
        });
      }
    }
  }
  const stays = [...byReservation.values()].sort(byRecency);
  const names = stays.map((stay) => displayFirstName(stay.firstName));
  const usable = names.filter((name): name is string => Boolean(name));
  const distinct = new Set(usable.map((name) => name.toLowerCase()));
  const allNamed = usable.length === stays.length;
  return {
    stayCount: stays.length,
    firstName: allNamed && distinct.size === 1 ? usable[0] : null,
    oneGuest: stays.length <= 1 || (allNamed && distinct.size === 1),
    stays,
  };
}

/** A PMS date as YYYY-MM-DD, or null. */
function isoDate(value: unknown): string | null {
  const date =
    value instanceof Date
      ? value
      : typeof value === 'string'
        ? new Date(value)
        : null;
  return date && !Number.isNaN(date.getTime())
    ? date.toISOString().slice(0, 10)
    : null;
}

/** The room type's name, or null when the PMS gave only an id or nothing. */
function roomTypeNameOf(reservation: ReservationDTO): string | null {
  const name = String(reservation.room_type ?? '').trim();
  return name && name !== 'NaN' && !/^\d+$/.test(name) ? name : null;
}

/**
 * Gather's loyal-guest welcome and "same room as last time", for hotels with
 * `call_forwarding_configuration.loyal_guest.enabled` on a PMS that lists
 * stays by phone ({@link IPMSReservationService.getStayHistoryByPhone};
 * Cloudbeds today). Counts the stays (checked out, and by default checked in
 * now) booked as main guest under the caller's phone number at the hotel and
 * at its `sister_hotel_ids`, each hotel read with its own PMS connection. At
 * `min_stays` (default 3) the caller is a loyal guest. Asked for, it also
 * gives the room type of the most recent completed stay at this hotel.
 *
 * Only the caller's own number is ever looked up (a call's caller ID, a
 * text's sender). The answer carries a first name, a count and a room type,
 * never a last name, email, address, date, room, reservation id or the
 * number. A first name and a last stay are given only when every stay is
 * under the same usable first name. Nothing here throws: hotels that fail or
 * take longer than {@link LOYAL_GUEST_LOOKUP_TIMEOUT_MS} are left out, and
 * when none answers the caller is `{ found: false }`. A count is cached for
 * {@link LOYAL_GUEST_CACHE_TTL_MS} per hotel, settings and number
 * ({@link LOYAL_GUEST_INCOMPLETE_CACHE_TTL_MS} when a hotel or search was
 * missing). Logs carry ids, counts and the number's last 4 digits only.
 */
export class LoyalGuestService {
  private readonly cache = new Map<
    string,
    { history: StayHistory; expiresAt: number }
  >();
  private readonly inflight = createKeyedSingleFlightRunner();

  constructor(
    private readonly pmsServices: Pick<
      PMSServiceFactory,
      'getReservationService'
    > = pmsServiceFactory,
    private readonly hotels: Pick<HotelService, 'getHotelById'> = hotelService,
    private readonly now: () => number = () => Date.now(),
    private readonly timeoutMs: number = LOYAL_GUEST_LOOKUP_TIMEOUT_MS,
  ) {}

  async lookup(
    hotel: Hotel,
    configuration: HotelConfiguration | null,
    request: LoyalGuestRequest,
  ): Promise<LoyalGuestResult> {
    const settings = loyalGuestConfigOf(configuration);
    if (settings?.enabled !== true || !(await this.canListStays(hotel))) {
      return DISABLED;
    }

    const phone = request.callerNumber ?? '';
    const phoneKey = phoneMatchKey(phone);
    if (!phoneKey) {
      logger.info('LoyalGuestService: no caller phone number to look up', {
        hotelId: hotel.id,
      });
      this.emitKpi(KpiStat.GuestLoyaltyLookupNoCallerNumber, hotel);
      return NOT_COUNTED;
    }

    const threshold = minStaysOf(settings);
    const sisterIds = sisterHotelIdsOf(hotel, settings);
    const includeCurrentStay = settings.include_current_stay !== false;
    const context = { hotelId: hotel.id, phoneSuffix: phoneKey.slice(-4) };
    const key = [
      hotel.id,
      sisterIds.join(','),
      includeCurrentStay ? 'with_current_stay' : 'completed_only',
      phoneKey,
    ].join('|');

    let history = this.cached(key);
    const cached = history !== null;
    if (!history) {
      try {
        history = await this.inflight.run(key, () =>
          this.countCallerStays(hotel, sisterIds, key, {
            phone,
            includeCurrentStay,
            timeoutMs: this.timeoutMs,
          }),
        );
      } catch (error) {
        return this.fail(hotel, context, errorMessage(error));
      }
    }

    const result = this.answer(hotel, history, threshold, {
      ...context,
      sisterHotels: sisterIds.length,
      cached,
    });
    if (!request.includeLastStay) {
      return result;
    }
    return {
      ...result,
      last_stay: await this.lastStayOf(hotel, history, context),
    };
  }

  /** Whether the hotel's own PMS lists stays by phone; logged when it can't. */
  private async canListStays(hotel: Hotel): Promise<boolean> {
    let reason = 'its PMS cannot list stays by phone';
    try {
      const pmsService = await this.pmsServices.getReservationService(hotel.id);
      if (pmsService.getStayHistoryByPhone) return true;
    } catch (error) {
      reason = errorMessage(error);
    }
    logger.warn(
      'LoyalGuestService: loyal_guest is on, but stays cannot be counted for this hotel',
      { hotelId: hotel.id, pmsProvider: hotel.pms_provider, reason },
    );
    return false;
  }

  /**
   * Lists the stays at the hotel and its sister hotels in parallel and counts
   * them. Throws when no hotel could be read. A count with a hotel or a
   * search missing is used once but not cached, since it may be short.
   */
  private async countCallerStays(
    hotel: Hotel,
    sisterIds: string[],
    key: string,
    request: StayHistoryRequest,
  ): Promise<StayHistory> {
    const searches = await Promise.all([
      this.searchHotel(hotel, request),
      ...sisterIds.map((id) => this.searchHotel(id, request)),
    ]);
    const searched = searches.filter(
      (search): search is Extract<HotelSearch, { status: 'searched' }> =>
        search.status === 'searched',
    );
    const failed = searches.filter(
      (search) => search.status === 'failed',
    ).length;
    if (searched.length === 0) {
      throw new Error(`no hotel's stays could be read (${failed} failed)`);
    }
    const history = countStays(searched);
    if (failed === 0 && searched.every((search) => search.complete)) {
      this.remember(key, history, LOYAL_GUEST_CACHE_TTL_MS);
    } else {
      this.remember(key, history, LOYAL_GUEST_INCOMPLETE_CACHE_TTL_MS);
      logger.warn(
        'LoyalGuestService: some stays could not be listed; the count may be short and is cached briefly',
        {
          hotelId: hotel.id,
          failedHotels: failed,
          hotels: searches.length,
          cacheMs: LOYAL_GUEST_INCOMPLETE_CACHE_TTL_MS,
        },
      );
    }
    return history;
  }

  /** One hotel's stays under the number, within the time limit; never throws. */
  private async searchHotel(
    target: Hotel | string,
    request: StayHistoryRequest,
  ): Promise<HotelSearch> {
    const hotelId = typeof target === 'string' ? target : target.id;
    const started = this.now();
    const margin = Math.min(
      LOYAL_GUEST_PMS_MARGIN_MS,
      Math.floor(this.timeoutMs / 4),
    );
    try {
      return await withTimeoutWithFallback<HotelSearch>(
        async () => {
          const hotel =
            typeof target === 'string'
              ? await this.hotels.getHotelById(target)
              : target;
          const pmsService = await this.pmsServices.getReservationService(
            hotel.id,
          );
          if (!pmsService.getStayHistoryByPhone) {
            logger.warn(
              "LoyalGuestService: a sister hotel's PMS cannot list stays by phone; its stays are not counted",
              { hotelId, pmsProvider: hotel.pms_provider },
            );
            return UNSUPPORTED;
          }
          const { stays, complete } = await pmsService.getStayHistoryByPhone(
            hotel,
            {
              ...request,
              timeoutMs: Math.max(
                1,
                this.timeoutMs - margin - (this.now() - started),
              ),
            },
          );
          return { status: 'searched', hotel, stays, complete };
        },
        this.timeoutMs,
        FAILED,
        () =>
          logger.warn('LoyalGuestService: stays not listed in time', {
            hotelId,
            timeoutMs: this.timeoutMs,
          }),
      );
    } catch (error) {
      logger.warn('LoyalGuestService: stays could not be listed', {
        hotelId,
        error: errorMessage(error),
      });
      return FAILED;
    }
  }

  /**
   * The room type of the most recent stay the guest has checked out of at
   * this hotel, by check-out date. Stays the PMS listed with their dates need
   * no further read; others (at most {@link LAST_STAY_READS}) are read one by
   * one. Null when no completed stay at this hotel could be read, or when
   * the stays aren't all under one first name, since the caller may then be
   * someone else on a shared phone.
   */
  private async lastStayOf(
    hotel: Hotel,
    history: StayHistory,
    context: Record<string, unknown>,
  ): Promise<LastStay | null> {
    if (history.lastStay) return history.lastStay;
    if (history.stayCount === 0) return null;
    if (!history.oneGuest) {
      logger.info(
        'LoyalGuestService: stays not all under one first name; no last stay given',
        context,
      );
      return null;
    }

    const today = this.todayAt(hotel);
    const own = history.stays.filter((stay) => stay.hotel.id === hotel.id);
    const candidates: {
      checkIn: string;
      checkOut: string;
      roomType: string | null;
    }[] = [];
    for (const stay of own) {
      if (stay.checkIn && stay.checkOut) {
        candidates.push({
          checkIn: stay.checkIn,
          checkOut: stay.checkOut,
          roomType: roomTypeNameOf({
            room_type: stay.roomTypeName,
          } as ReservationDTO),
        });
      }
    }
    const undated = own
      .filter((stay) => !stay.checkOut)
      .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
      .slice(0, LAST_STAY_READS);
    const reservations = await Promise.all(
      undated.map((stay) =>
        this.readStay({ hotel, reservationId: stay.reservationId }),
      ),
    );
    for (const reservation of reservations) {
      const checkIn = isoDate(reservation?.check_in);
      const checkOut = isoDate(reservation?.check_out);
      if (!reservation || !checkIn || !checkOut) continue;
      candidates.push({
        checkIn,
        checkOut,
        roomType: roomTypeNameOf(reservation),
      });
    }

    let latest: (typeof candidates)[number] | null = null;
    for (const candidate of candidates) {
      // The stay the guest is on now, or one still to come, isn't "last time".
      if (candidate.checkOut > today) continue;
      if (
        latest &&
        (candidate.checkOut < latest.checkOut ||
          (candidate.checkOut === latest.checkOut &&
            candidate.checkIn <= latest.checkIn))
      ) {
        continue;
      }
      latest = candidate;
    }

    logger.info('LoyalGuestService: last stay looked up', {
      ...context,
      staysAtThisHotel: own.length,
      staysRead: reservations.filter(Boolean).length,
      found: latest !== null,
    });
    if (!latest) return null;
    history.lastStay = { room_type: latest.roomType };
    return history.lastStay;
  }

  /** One stay from its hotel's PMS (`lookupReservationsById`), or null; never throws. */
  private async readStay(ref: {
    hotel: Hotel;
    reservationId: string;
  }): Promise<ReservationDTO | null> {
    try {
      return await withTimeoutWithFallback(
        async () => {
          const pmsService = await this.pmsServices.getReservationService(
            ref.hotel.id,
          );
          const [reservation] = await pmsService.lookupReservationsById(
            ref.hotel,
            ref.reservationId,
          );
          return reservation ?? null;
        },
        this.timeoutMs,
        null,
      );
    } catch (error) {
      logger.warn('LoyalGuestService: a stay could not be read', {
        hotelId: ref.hotel.id,
        error: errorMessage(error),
      });
      return null;
    }
  }

  /** Today's date (YYYY-MM-DD) where the hotel is, or in UTC when its timezone is unknown. */
  private todayAt(hotel: Hotel): string {
    try {
      return dayjs(this.now()).tz(hotel.timezone).format('YYYY-MM-DD');
    } catch {
      return dayjs(this.now()).utc().format('YYYY-MM-DD');
    }
  }

  private cached(key: string): StayHistory | null {
    const entry = this.cache.get(key);
    return entry && entry.expiresAt > this.now() ? entry.history : null;
  }

  private remember(key: string, history: StayHistory, ttlMs: number): void {
    const now = this.now();
    this.cache.delete(key);
    this.cache.set(key, { history, expiresAt: now + ttlMs });
    if (this.cache.size <= LOYAL_GUEST_CACHE_MAX_ENTRIES) return;
    for (const [cachedKey, entry] of this.cache) {
      if (entry.expiresAt <= now) this.cache.delete(cachedKey);
    }
    for (const cachedKey of this.cache.keys()) {
      if (this.cache.size <= LOYAL_GUEST_CACHE_MAX_ENTRIES) break;
      this.cache.delete(cachedKey);
    }
  }

  private answer(
    hotel: Hotel,
    history: StayHistory,
    threshold: number,
    context: Record<string, unknown>,
  ): CountedResult {
    const isLoyal = history.stayCount >= threshold;
    logger.info('LoyalGuestService: stays counted', {
      ...context,
      stayCount: history.stayCount,
      threshold,
      isLoyal,
    });
    this.emitKpi(
      isLoyal
        ? KpiStat.GuestLoyaltyLookupLoyal
        : KpiStat.GuestLoyaltyLookupNotLoyal,
      hotel,
    );
    return {
      found: history.stayCount > 0,
      is_loyal: isLoyal,
      first_name: isLoyal ? history.firstName : null,
      stay_count: history.stayCount,
      threshold,
    };
  }

  private fail(
    hotel: Hotel,
    context: Record<string, unknown>,
    reason: string,
  ): LoyalGuestResult {
    logger.warn(
      'LoyalGuestService: stays could not be counted; treating the caller as not found',
      { ...context, error: reason },
    );
    this.emitKpi(KpiStat.GuestLoyaltyLookupFailed, hotel);
    return NOT_COUNTED;
  }

  private emitKpi(stat: KpiStatValue, hotel: Hotel): void {
    logKpi({
      stat,
      value: 1,
      contextName: 'LoyalGuestService.lookup',
      clientId: hotel.assistant_phone_number,
    });
  }
}

export const loyalGuestService = new LoyalGuestService();
