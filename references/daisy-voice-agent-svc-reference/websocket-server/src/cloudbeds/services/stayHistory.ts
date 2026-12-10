import { phoneMatchKey } from '../../lockbox/matching/callerMatch';
import { Hotel as HotelModel } from '../../models/Hotel';
import {
  PhoneStay,
  StayHistoryByPhone,
  StayHistoryRequest,
} from '../../pms/types/IPMSReservationService';
import {
  createKeyedConcurrencyLimiter,
  KeyedConcurrencyLimiter,
} from '../../utils/keyedConcurrencyLimiter';
import logger from '../../utils/logger';
import { maskDigits } from '../../utils/maskContact';
import {
  CloudbedsGetGuestListQuery,
  CloudbedsGetReservationResponseData,
  CloudbedsGetReservationsByGuestIdQuery,
  CloudbedsGuestListEntry,
} from '../types';
import type { CloudbedsCredentials } from './cloudbedsCredentials';

/** Cloudbeds' largest page. A number with more stays than this is a loyal guest anyway. */
const PAGE_SIZE = 100;
const MAX_PHONE_DIGITS = 15;
/** A stay that happened: the guest checked out. */
const COMPLETED_STAY = 'checked_out';
/** The guest is in the hotel now. */
const CURRENT_STAY = 'checked_in';
/**
 * Requests in flight at once per Cloudbeds API key, across every hotel and
 * lookup sharing it (a hotel group's properties often share one key), so a
 * lookup never bursts into the rate budget the same call's availability and
 * booking requests need.
 */
export const STAY_HISTORY_CONCURRENCY_PER_KEY = 3;
/** Guest profiles under one number whose reservations are listed, per hotel. */
export const MAX_PROFILES_PER_HOTEL = 5;

const sharedLimiter = createKeyedConcurrencyLimiter(
  STAY_HISTORY_CONCURRENCY_PER_KEY,
);

/** What {@link readCloudbedsStayHistory} needs: the hotel's credentials and the Cloudbeds calls. */
export interface CloudbedsStayHistoryDeps {
  resolveCredentials(hotel: HotelModel): Promise<CloudbedsCredentials>;
  getGuestList(
    query: CloudbedsGetGuestListQuery,
    ctx: { apiToken: string; hotelId?: string },
    options?: { timeoutMs?: number },
  ): Promise<CloudbedsGuestListEntry[]>;
  getReservationsByGuestId(
    query: CloudbedsGetReservationsByGuestIdQuery,
    ctx: { apiToken: string; hotelId?: string },
    options?: { timeoutMs?: number },
  ): Promise<CloudbedsGetReservationResponseData[]>;
  /** Defaults to one limiter shared by the whole process. */
  limiter?: KeyedConcurrencyLimiter;
  /** Defaults to `Date.now`. */
  now?: () => number;
}

/** A request still waiting for a slot when the lookup's time ran out: it is never sent. */
export class StayHistoryDeadlineError extends Error {
  constructor() {
    super(
      'readCloudbedsStayHistory: time limit passed before the request could start',
    );
    this.name = 'StayHistoryDeadlineError';
  }
}

/**
 * The strings Cloudbeds may hold a caller's number as, most common first.
 * Its guest-list phone filter matches the stored text exactly (a booking
 * Daisy made matched `19108918338` but not `+19108918338` or `9108918338`).
 * For a North American number these are the forms found in Gather's
 * Cloudbeds (Nov 2026, 300 guests): `+1XXXXXXXXXX` (56%), `XXXXXXXXXX`
 * (34%), `XXX-XXX-XXXX` (7%), and Daisy's own `1XXXXXXXXXX`. Empty for
 * something that isn't a phone number.
 */
export function guestPhoneLookupVariants(
  phone: string | null | undefined,
): string[] {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (phoneMatchKey(digits) === null || digits.length > MAX_PHONE_DIGITS) {
    return [];
  }
  const isNanp = digits.length === 11 && digits.startsWith('1');
  const isNanpNational = digits.length === 10 && /^[2-9]/.test(digits);
  if (isNanp || isNanpNational) {
    const national = isNanp ? digits.slice(1) : digits;
    const dashed = `${national.slice(0, 3)}-${national.slice(3, 6)}-${national.slice(6)}`;
    return [`+1${national}`, national, dashed, `1${national}`];
  }
  return [`+${digits}`, digits];
}

function textOf(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim();
}

/** A PMS date (YYYY-MM-DD, possibly with a time) as YYYY-MM-DD, or null. */
function dayOf(value: unknown): string | null {
  const day = textOf(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

/**
 * A guest-list row as a stay, or null when it doesn't count: no reservation
 * id, an anonymized guest, or a status other than the requested ones. A row
 * without a status is one Cloudbeds returned for the requested statuses.
 */
function phoneStayOf(
  row: CloudbedsGuestListEntry,
  statuses: readonly string[],
): PhoneStay | null {
  const reservationId = textOf(row?.reservationID);
  if (!reservationId || row.isAnonymized === true) return null;
  const status = textOf(row.status).toLowerCase();
  if (status && !statuses.includes(status)) return null;
  return {
    reservationId,
    firstName:
      typeof row.guestFirstName === 'string' ? row.guestFirstName : null,
    isMainGuest: row.isMainGuest !== false,
    modifiedAt: textOf(row.dateModified),
  };
}

/**
 * A profile's reservation as a stay: only where the profile is the main
 * guest and the status counts. Carries the dates and room type, so the last
 * stay needs no further read.
 */
function profileStayOf(
  reservation: CloudbedsGetReservationResponseData,
  guestId: string,
  firstName: string | null,
  statuses: readonly string[],
): PhoneStay | null {
  const reservationId = textOf(reservation?.reservationID);
  if (!reservationId || textOf(reservation.guestID) !== guestId) return null;
  if (!statuses.includes(textOf(reservation.status).toLowerCase())) {
    return null;
  }
  const roomTypeName = textOf(reservation.rooms?.[0]?.roomTypeName) || null;
  return {
    reservationId,
    firstName,
    isMainGuest: true,
    modifiedAt: textOf(reservation.dateModified),
    checkIn: dayOf(reservation.startDate),
    checkOut: dayOf(reservation.endDate),
    roomTypeName,
  };
}

/**
 * `IPMSReservationService.getStayHistoryByPhone` for Cloudbeds. Searches the
 * hotel's own property with `GET /getGuestList` (main guests, counted
 * statuses) for each stored form of the number
 * ({@link guestPhoneLookupVariants}). The list gives one row per guest
 * profile, and a profile can hold several stays, so each profile found (at
 * most {@link MAX_PROFILES_PER_HOTEL}) is then listed with
 * `GET /getReservations?guestID=`, which also gives each stay's dates and
 * room type. Every request waits for one of the API key's
 * {@link STAY_HISTORY_CONCURRENCY_PER_KEY} slots, within one deadline of
 * `request.timeoutMs` for the whole hotel. Throws when no phone
 * search worked; when only some searches did, what was found comes back with
 * `complete: false`.
 */
export async function readCloudbedsStayHistory(
  deps: CloudbedsStayHistoryDeps,
  hotel: HotelModel,
  request: StayHistoryRequest,
): Promise<StayHistoryByPhone> {
  const now = deps.now ?? Date.now;
  // One deadline for the whole hotel: a request that waited for a slot gets
  // only the time left, and one still waiting when it passes is never sent,
  // so nothing keeps spending the key's rate budget after the caller gave up.
  const deadline = now() + request.timeoutMs;
  const variants = guestPhoneLookupVariants(request.phone);
  if (variants.length === 0) {
    return { stays: [], complete: true };
  }
  const statuses = request.includeCurrentStay
    ? [COMPLETED_STAY, CURRENT_STAY]
    : [COMPLETED_STAY];
  const { propertyID, apiToken, hotelId } =
    await deps.resolveCredentials(hotel);
  const limiter = deps.limiter ?? sharedLimiter;
  const ctx = { apiToken, hotelId };
  const limited = <T>(task: (options: { timeoutMs: number }) => Promise<T>) =>
    limiter.run(apiToken, () => {
      const timeoutMs = deadline - now();
      return timeoutMs > 0
        ? task({ timeoutMs })
        : Promise.reject(new StayHistoryDeadlineError());
    });

  const base: CloudbedsGetGuestListQuery = {
    propertyIDs: propertyID,
    status: statuses.join(','),
    excludeSecondaryGuests: true,
    pageSize: PAGE_SIZE,
  };
  const searches = await Promise.allSettled(
    variants.map((phone) =>
      limited((options) =>
        deps.getGuestList({ ...base, guestPhone: phone }, ctx, options),
      ),
    ),
  );

  const rows: CloudbedsGuestListEntry[] = [];
  let failures = 0;
  let firstFailure: unknown;
  for (const outcome of searches) {
    if (outcome.status === 'fulfilled') {
      rows.push(...outcome.value);
    } else {
      failures += 1;
      firstFailure ??= outcome.reason;
    }
  }
  if (failures === searches.length) {
    throw firstFailure;
  }

  const stays = rows
    .map((row) => phoneStayOf(row, statuses))
    .filter((stay): stay is PhoneStay => stay !== null);

  const profiles = new Map<string, string | null>();
  for (const row of rows) {
    const guestId = textOf(row.guestID);
    if (!guestId || row.isAnonymized === true || row.isMainGuest === false) {
      continue;
    }
    if (!profiles.has(guestId)) {
      profiles.set(
        guestId,
        typeof row.guestFirstName === 'string' ? row.guestFirstName : null,
      );
    }
  }
  const listed = [...profiles.entries()].slice(0, MAX_PROFILES_PER_HOTEL);
  const profileLists = await Promise.allSettled(
    listed.map(([guestID]) =>
      limited((options) =>
        deps.getReservationsByGuestId(
          { propertyID, guestID, includeAllRooms: true, pageSize: PAGE_SIZE },
          ctx,
          options,
        ),
      ),
    ),
  );
  let profileFailures = 0;
  for (const [index, outcome] of profileLists.entries()) {
    if (outcome.status === 'rejected') {
      profileFailures += 1;
      firstFailure ??= outcome.reason;
      continue;
    }
    const [guestId, firstName] = listed[index];
    for (const reservation of outcome.value) {
      const stay = profileStayOf(reservation, guestId, firstName, statuses);
      if (stay) stays.push(stay);
    }
  }

  const complete =
    failures === 0 &&
    profileFailures === 0 &&
    profiles.size <= MAX_PROFILES_PER_HOTEL;
  if (!complete) {
    logger.warn(
      'readCloudbedsStayHistory: some searches failed or were skipped; the count may be short',
      {
        hotelId: hotel.id,
        failedSearches: failures,
        searches: searches.length,
        failedProfiles: profileFailures,
        profiles: profiles.size,
        error:
          firstFailure === undefined
            ? undefined
            : maskDigits(
                firstFailure instanceof Error
                  ? firstFailure.message
                  : String(firstFailure),
              ),
      },
    );
  }
  return { stays, complete };
}
