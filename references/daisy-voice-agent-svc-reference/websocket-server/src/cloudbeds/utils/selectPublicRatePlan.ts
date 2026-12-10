import dayjs from 'dayjs';
import { RateCodeConfig } from '../../types/hotelConfiguration';
import { roundCurrency } from '../../utils/helper';
import {
  CloudbedsRate,
  CloudbedsRatePlanNight,
  CloudbedsRoomTypeRatePlan,
} from '../types';

/** `ratePlanNamePublic` of a Cloudbeds property's base plan, the one `getRate` prices. */
const DEFAULT_RATE_PLAN_NAME = 'default';

export interface PublicRatePlanSettings {
  excludeRatePlans: string[];
  /** Promo codes the agent may apply for this hotel (`rate_code_config.promo_codes`). */
  promoCodes: string[];
  /** `rate_code_config.include_rate_plans`: the only public plans quoted. Unset: every public plan. */
  includeRatePlans?: string[];
  /** `rate_code_config.quote_all_rate_plans`: every plan is quoted, and only the one the guest names is booked. */
  quoteAllRatePlans?: true;
  /** `rate_code_config.full_deposit`: plans whose whole total is due at booking. */
  fullDepositRatePlans?: string[];
}

/** A rate plan row that can be booked for the whole stay, with its nights in stay order. */
export interface CloudbedsRatePlanOffer {
  row: CloudbedsRoomTypeRatePlan;
  nights: CloudbedsRatePlanNight[];
  /** Sum of the nightly rates, before taxes and fees. */
  total: number;
  isDefault: boolean;
}

export interface CloudbedsRatePlanSelection extends CloudbedsRatePlanOffer {
  /** The default plan's `total` for the same stay, when Cloudbeds offers it. */
  standardTotal: number | null;
  /** The promo code the chosen plan needs; null for a public plan. */
  promoCode: string | null;
  /** The cheapest promo plan among the candidates, chosen or not. */
  bestPromoOffer: CloudbedsRatePlanOffer | null;
}

export interface CloudbedsStay {
  startDate: string; // YYYY-MM-DD, check-in
  endDate: string; // YYYY-MM-DD, check-out
}

/** `rate_code_config` → the public rate plan settings, or null when the hotel hasn't opted in. */
export function publicRatePlanSettings(
  rateCodeConfig: RateCodeConfig | null | undefined,
): PublicRatePlanSettings | null {
  if (rateCodeConfig?.public_rate_plans !== true) return null;
  const includeRatePlans = rateCodeConfig.include_rate_plans ?? [];
  const fullDepositRatePlans = rateCodeConfig.full_deposit ?? [];
  // The keys added after public_rate_plans are set only when configured, so
  // a hotel without them gets exactly the settings it had before.
  return {
    excludeRatePlans: rateCodeConfig.exclude_rate_plans ?? [],
    promoCodes: (rateCodeConfig.promo_codes ?? [])
      .map((code) => code.trim())
      .filter(Boolean),
    ...(includeRatePlans.length > 0 && { includeRatePlans }),
    ...(rateCodeConfig.quote_all_rate_plans === true && {
      quoteAllRatePlans: true,
    }),
    ...(fullDepositRatePlans.length > 0 && { fullDepositRatePlans }),
  };
}

/**
 * The hotel's own spelling of `requested` when it is one of the promo codes
 * the agent may apply (case-insensitive), else null. Any other code, however
 * real in Cloudbeds, is never sent.
 */
export function allowedPromoCode(
  settings: PublicRatePlanSettings,
  requested: string | null | undefined,
): string | null {
  const wanted = requested?.trim().toUpperCase();
  if (!wanted) return null;
  return (
    settings.promoCodes.find((code) => code.toUpperCase() === wanted) ?? null
  );
}

/**
 * The public rows plus the rows Cloudbeds returned for a promo code. A row the
 * public call also listed is a public plan, so it is kept once, as public.
 */
export function mergePromoRows(
  publicRows: CloudbedsRoomTypeRatePlan[],
  promoRows: CloudbedsRoomTypeRatePlan[],
): CloudbedsRoomTypeRatePlan[] {
  const publicRateIds = new Set(publicRows.map((row) => row.roomRateID));
  return [
    ...publicRows,
    ...promoRows.filter((row) => !publicRateIds.has(row.roomRateID)),
  ];
}

const normalizeName = (name: string) => name.trim().toLowerCase();

/** A plan's public name as the agent says and sends it back: trimmed, single-spaced. */
export function ratePlanDisplayName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

/**
 * {@link normalizeName} that also collapses repeated inner whitespace, since
 * Cloudbeds names can carry stray spaces ("Pay Now  - Non Refundable"). Used
 * only for the keys added with it (include_rate_plans, full_deposit, the plan
 * a guest names with quote_all_rate_plans), so exclude_rate_plans and the
 * preferred plan of a hotel without them match exactly as before.
 */
const normalizePlanName = (name: string) =>
  ratePlanDisplayName(name).toLowerCase();

function isDefaultRatePlan(name: string): boolean {
  return normalizeName(name) === DEFAULT_RATE_PLAN_NAME;
}

function isNamedIn(names: string[], name: string): boolean {
  const wanted = normalizePlanName(name);
  return names.some((listed) => normalizePlanName(listed) === wanted);
}

/** True when `ratePlanName` is one of the hotel's `full_deposit` plans. */
export function isFullDepositRatePlan(
  fullDepositRatePlans: string[] | undefined,
  ratePlanName: string | null | undefined,
): boolean {
  if (!ratePlanName?.trim() || !fullDepositRatePlans?.length) return false;
  return isNamedIn(fullDepositRatePlans, ratePlanName);
}

type CandidateSettings = Pick<
  PublicRatePlanSettings,
  'excludeRatePlans' | 'includeRatePlans'
>;

/**
 * The hotel's candidate plans: not excluded and, with `includeRatePlans`, a
 * listed public plan. Promo plans are governed by `promo_codes`, not the
 * include list.
 */
function candidateFilter({
  excludeRatePlans,
  includeRatePlans,
}: CandidateSettings): (row: CloudbedsRoomTypeRatePlan) => boolean {
  const excluded = new Set(excludeRatePlans.map(normalizeName));
  return (row) =>
    !excluded.has(normalizeName(row.ratePlanNamePublic)) &&
    (!includeRatePlans ||
      Boolean(row.promoCode) ||
      isNamedIn(includeRatePlans, row.ratePlanNamePublic));
}

function stayNights({ startDate, endDate }: CloudbedsStay): string[] {
  const nights: string[] = [];
  const checkOut = dayjs(endDate);
  for (
    let night = dayjs(startDate);
    night.isBefore(checkOut);
    night = night.add(1, 'day')
  ) {
    nights.push(night.format('YYYY-MM-DD'));
  }
  return nights;
}

/**
 * The rows that can be booked for the stay: rooms left, exactly one priced
 * night (rate > 0) for every night of the stay. Nights Cloudbeds lists outside
 * the stay are ignored.
 */
function ratePlanOffers(
  rows: CloudbedsRoomTypeRatePlan[],
  stay: CloudbedsStay,
): CloudbedsRatePlanOffer[] {
  const nightsOfStay = stayNights(stay);
  if (nightsOfStay.length === 0) return [];
  return rows.flatMap((row): CloudbedsRatePlanOffer[] => {
    if (!(row.roomsAvailable > 0)) return [];
    const byDate = new Map<string, CloudbedsRatePlanNight[]>();
    for (const night of row.roomRateDetailed ?? []) {
      byDate.set(night.date, [...(byDate.get(night.date) ?? []), night]);
    }
    const nights: CloudbedsRatePlanNight[] = [];
    for (const date of nightsOfStay) {
      const entries = byDate.get(date) ?? [];
      if (entries.length !== 1) return [];
      const rate = Number(entries[0].rate);
      if (!Number.isFinite(rate) || rate <= 0) return [];
      nights.push({ date, rate });
    }
    return [
      {
        row,
        nights,
        total: roundCurrency(nights.reduce((sum, n) => sum + n.rate, 0)),
        isDefault: !row.promoCode && isDefaultRatePlan(row.ratePlanNamePublic),
      },
    ];
  });
}

function compareRateIds(a: string, b: string): number {
  const bothNumeric = /^\d+$/.test(a) && /^\d+$/.test(b);
  if (bothNumeric) return Number(a) - Number(b);
  return a.localeCompare(b);
}

/**
 * Lowest total first; a tie goes to a public plan over a promo plan, then to
 * the default plan, then to the lowest `roomRateID`.
 */
function byPrice(a: CloudbedsRatePlanOffer, b: CloudbedsRatePlanOffer): number {
  return (
    a.total - b.total ||
    Number(Boolean(a.row.promoCode)) - Number(Boolean(b.row.promoCode)) ||
    Number(b.isDefault) - Number(a.isDefault) ||
    compareRateIds(a.row.roomRateID, b.row.roomRateID)
  );
}

/** The bookable offers, the hotel's candidates among them, and the candidates by price. */
function rankOffers(
  rows: CloudbedsRoomTypeRatePlan[],
  stay: CloudbedsStay,
  settings: CandidateSettings,
) {
  const offers = ratePlanOffers(rows, stay);
  const isCandidate = candidateFilter(settings);
  const candidates = offers.filter((offer) => isCandidate(offer.row));
  return { offers, candidates, ranked: [...candidates].sort(byPrice) };
}

/**
 * Picks the rate plan to quote for one room type from its
 * `getAvailableRoomTypes` rows (with a promo code's rows merged in when the
 * guest gave an allowed code): among the plans bookable for the whole stay,
 * not in `excludeRatePlans` and, when set, in `includeRatePlans`,
 * `preferredRatePlanName` when it is one of
 * the public ones, else the single lowest total, so a promo plan and a public discount
 * never stack. A tie goes to a public plan over a promo plan, then to the
 * default plan, then to the lowest `roomRateID`. Null when no plan can be
 * booked.
 */
export function selectPublicRatePlan(
  rows: CloudbedsRoomTypeRatePlan[],
  stay: CloudbedsStay,
  {
    preferredRatePlanName,
    ...settings
  }: CandidateSettings & {
    preferredRatePlanName?: string | null;
  },
): CloudbedsRatePlanSelection | null {
  const { offers, candidates, ranked } = rankOffers(rows, stay, settings);
  if (candidates.length === 0) return null;

  // A promo plan is only ever chosen for being the lowest price.
  const preferred = preferredRatePlanName?.trim()
    ? candidates.find(
        (offer) =>
          !offer.row.promoCode &&
          normalizeName(offer.row.ratePlanNamePublic) ===
            normalizeName(preferredRatePlanName),
      )
    : undefined;
  return toSelection(preferred ?? ranked[0], offers, ranked);
}

function toSelection(
  chosen: CloudbedsRatePlanOffer,
  offers: CloudbedsRatePlanOffer[],
  ranked: CloudbedsRatePlanOffer[],
): CloudbedsRatePlanSelection {
  return {
    ...chosen,
    standardTotal: offers.find((offer) => offer.isDefault)?.total ?? null,
    promoCode: chosen.row.promoCode ?? null,
    bestPromoOffer: ranked.find((offer) => offer.row.promoCode) ?? null,
  };
}

/**
 * Every plan {@link selectPublicRatePlan} could pick for the room type and
 * stay (`quote_all_rate_plans`), lowest total first, each with the same
 * standard total. Empty when no plan can be booked.
 */
export function listPublicRatePlans(
  rows: CloudbedsRoomTypeRatePlan[],
  stay: CloudbedsStay,
  settings: CandidateSettings,
): CloudbedsRatePlanSelection[] {
  const { offers, ranked } = rankOffers(rows, stay, settings);
  return ranked.map((offer) => toSelection(offer, offers, ranked));
}

/**
 * The listed plan the guest named (`quote_all_rate_plans`), matched like
 * `include_rate_plans`; a public plan wins over a promo plan of the same
 * name. Null when that plan isn't listed: the caller must not book another.
 */
export function findNamedRatePlan(
  listed: CloudbedsRatePlanSelection[],
  ratePlanName: string,
): CloudbedsRatePlanSelection | null {
  const named = listed.filter((plan) =>
    isNamedIn([ratePlanName], plan.row.ratePlanNamePublic),
  );
  return named.find((plan) => !plan.promoCode) ?? named[0] ?? null;
}

/**
 * The quoted plan for a room type, if Cloudbeds still offers it for the whole
 * stay and it is still one of the hotel's plans (not excluded, and listed in
 * `includeRatePlans` when set). Cloudbeds books any `roomRateID` it is sent,
 * even outside the plan's own restrictions, so a plan is only booked when
 * this finds it.
 */
export function findOfferedRatePlan(
  rows: CloudbedsRoomTypeRatePlan[],
  stay: CloudbedsStay,
  roomRateID: string,
  settings: CandidateSettings,
): CloudbedsRatePlanOffer | null {
  return (
    ratePlanOffers(
      rows.filter((row) => row.roomRateID === roomRateID),
      stay,
    ).find((offer) => candidateFilter(settings)(offer.row)) ?? null
  );
}

/** The `getRate`-shaped rate that pricing and the stored quote use, built from a plan offer. */
export function toCloudbedsRate(offer: CloudbedsRatePlanOffer): CloudbedsRate {
  return {
    rateID: offer.row.roomRateID,
    isDerived: Boolean(offer.row.derivedType),
    roomRate: offer.total,
    totalRate: offer.total,
    roomsAvailable: offer.row.roomsAvailable,
    daysOfWeek: null,
    roomRateDetailed: offer.nights.map((night) => ({
      date: night.date,
      rate: night.rate,
      totalRate: night.rate,
      roomsAvailable: offer.row.roomsAvailable,
    })),
  };
}
