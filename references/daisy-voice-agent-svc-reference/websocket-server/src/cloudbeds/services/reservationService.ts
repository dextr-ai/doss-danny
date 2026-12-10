/**
 * Cloudbeds Reservation Service
 *
 * Implements the PMS-agnostic `IPMSReservationService` interface against
 * Cloudbeds' v1.3 API. Covers single- and multi-room availability, quotes,
 * reservation creation, cancellation, and modification (date, room type,
 * rate changes) via `PUT /putReservation`.
 *
 * Credential model:
 * - `hotels.business_id` carries the Cloudbeds `propertyID`.
 * - Bearer token is resolved from `hotel_configurations.external_auth_config`
 *   (encrypted at rest) via `resolveCloudbedsCredentials` (see
 *   `cloudbedsCredentials.ts`), which also refuses hotels whose integration
 *   has been marked disabled.
 *
 * Payment integration (from Stripe webhook):
 * - `cardToken` = `customer.payment_provider_customer_id`
 * - `paymentAuthorizationCode` = latest payment's `booking_confirmation_id`
 *   (set by `stripeWebhookService.handlePaymentIntentSucceeded`).
 *
 * `sourceID` on new reservations comes from
 * `hotel_configurations.dextr_pms_source_id`, Dextr's channel identifier
 * within the hotel's Cloudbeds account.
 */

import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';
import config from '../../config';
import { Hotel } from '../../dtos/Hotel';
import { Reservation as ReservationDTO } from '../../dtos/Reservation';
import { ReservationStatus } from '../../dtos/enum/ReservationStatus';
import { BadRequestError } from '../../errors/BadRequestError';
import { BaseError } from '../../errors/BaseError';
import { NoDataError } from '../../errors/NoDataError';
import { Hotel as HotelModel } from '../../models/Hotel';
import { HotelConfiguration } from '../../models/HotelConfiguration';
import {
  GetAvailabilityRequestParams,
  GetSingleRoomAvailabilityRequestParams,
} from '../../models/request/availability';
import { PeoplePerRoom } from '../../models/request/roomReservation';
import {
  ExternalModificationDateEntry,
  ExternalModificationInfo,
} from '../../pms/types/ExternalModification';
import {
  BookedRate,
  CreateReservationParams,
  CreateReservationResponse,
  IPMSReservationService,
  ReservationNotesContext,
  SpokenNameLookup,
  SpokenNameLookupRequest,
  StayHistoryByPhone,
  StayHistoryRequest,
} from '../../pms/types/IPMSReservationService';
import { PMSQuote } from '../../pms/types/Quote';
import { PMSQuoteRequest } from '../../pms/types/QuoteRequest';
import {
  determineDateModificationScenario,
  groupContiguousDates,
} from '../../pms/utils/dateModification';
import { hotelService } from '../../services/hotel/hotelService';
import { hotelConfigurationService } from '../../services/hotelConfiguration/hotelConfigurationService';
import { validateAndCorrectDates } from '../../services/roomReservation/helper';
import { getPetFeeStrategy } from '../../services/roomReservation/petFeeStrategies';
import { PaymentProvider } from '../../types/enums';
import {
  CloudbedsTaxRounding,
  DepositType,
  InitialDepositPolicy,
} from '../../types/hotelConfiguration';
import { withTimeoutWithFallback } from '../../utils/async';
import {
  formatCurrencyAmount,
  roundCurrency,
  truncateCurrency,
} from '../../utils/helper';
import { KpiStat, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import cloudbedsClient, { CloudbedsClient } from '../client/CloudbedsClient';
import {
  CloudbedsAPIError,
  CloudbedsConfigurationError,
  CloudbedsRoomUnavailableError,
} from '../errors';
import {
  CloudbedsGetReservationResponseData,
  CloudbedsGetRoomTypesQuery,
  CloudbedsItem,
  CloudbedsPetFeeQuote,
  CloudbedsPostItemRequest,
  CloudbedsPostReservationRequest,
  CloudbedsPostReservationResponseData,
  CloudbedsPutReservationRoomEntry,
  CloudbedsQuotedRatePlan,
  CloudbedsRate,
  CloudbedsRateDetailed,
  CloudbedsReservationsPage,
  CloudbedsRoomInfo,
  CloudbedsRoomType,
  CloudbedsRoomTypeRatePlan,
  CloudbedsTaxOrFee,
} from '../types';
import { CLOUDBEDS_ROUNDING_TOLERANCE } from '../utils/constants';
import {
  liteFridayNight,
  liteNightlyRates,
  liteRatePlanOptionsText,
  liteRatePlanText,
  liteStayDate,
} from '../utils/liteAvailabilityText';
import {
  mapCloudbedsGetReservationToReservationDTO,
  mapCloudbedsStatus,
} from '../utils/mapGetReservationToReservationDTO';
import {
  allowedPromoCode,
  CloudbedsRatePlanSelection,
  CloudbedsStay,
  findNamedRatePlan,
  findOfferedRatePlan,
  isFullDepositRatePlan,
  listPublicRatePlans,
  mergePromoRows,
  PublicRatePlanSettings,
  publicRatePlanSettings,
  ratePlanDisplayName,
  selectPublicRatePlan,
  toCloudbedsRate,
} from '../utils/selectPublicRatePlan';
import { findReservationsBySpokenName } from '../utils/spokenNameReservationMatch';
import { taxOrFeeAmountOn } from '../utils/taxOrFeeAmount';
import { unitsByRoomType } from '../utils/unitsByRoomType';
import { readCloudbedsBookedRates } from './bookedRates';
import { resolveCloudbedsCredentials } from './cloudbedsCredentials';
import {
  checkRequestedRoom,
  CloudbedsRequestedRoomCheck,
  postReservationWithRequestedRoom,
  settleRequestedRoom,
} from './requestedRoom';
import { readCloudbedsStayHistory } from './stayHistory';
dayjs.extend(utc);
dayjs.extend(timezone);

import {
  validateGetAvailableRoomTypesQuery,
  validateGetRateQuery,
  validateGetRoomTypesQuery,
} from '../validators/availabilityValidator';
import {
  validateCancelReservationParams,
  validateCreateReservationParams,
} from '../validators/reservationValidator';
import { validateGetRoomTypesCatalogQuery } from '../validators/roomTypesCatalogValidator';

/** Told to the guest when the quoted rate plan can't be booked at the quoted price any more. */
export const RATE_PLAN_CHANGED_MESSAGE =
  'The price quoted for this stay is no longer available, so nothing was booked. Please contact the hotel for the current price.';

/** `getReservations` pages for {@link CloudbedsReservationService.getArrivalsOrThrow}: Cloudbeds' largest page, and a cap. */
const ARRIVAL_PAGE_SIZE = 100;
const ARRIVAL_PAGES_MAX = 10;
/**
 * Without a check-out date, a reservation id ending is looked for among the
 * stays checking out from yesterday to this many days ahead.
 */
const ID_ENDING_LOOKUP_DAYS_AHEAD = 365;

export interface CloudbedsRoomGroup {
  room_id: string;
  room_name: string;
  available_units: number;
  deposit_rule_info: Record<string, unknown>;
  cancel_rule_info: Record<string, unknown>;
  pricing: {
    base_rate: number;
    taxes: number;
    fees: number;
    total_amount: number;
    /** Initial deposit amount after applying the hotel's deposit policy. Equals total_amount when no policy is configured. */
    amountCharged: number;
    currency: string;
    stay_dates: Array<{
      date: string;
      rate_amount: number;
      total_amount: number;
    }>;
  };
  raw_response: CloudbedsRate;
  /** Set only for hotels with `rate_code_config.public_rate_plans`. */
  rate_plan?: CloudbedsQuotedRatePlan;
  /**
   * `rate_code_config.quote_all_rate_plans`: every plan the room type can be
   * booked on, lowest total first; `rate_plan` and `pricing` are the first.
   */
  rate_plan_options?: CloudbedsRatePlanOption[];
}

/** A plan a room type can be booked on, priced on its own. */
export interface CloudbedsRatePlanOption {
  rate_plan: CloudbedsQuotedRatePlan;
  pricing: CloudbedsRoomGroup['pricing'];
}

/** The plan a room is booked on: `rooms[i][roomRateID]`, and the promo code a promo plan needs. */
interface CloudbedsRatePlanBooking {
  roomRateID: string;
  promoCode?: string;
}

interface CloudbedsPricingInput {
  rate: CloudbedsRate;
  taxesAndFees: CloudbedsTaxOrFee[];
  currency: string;
  checkIn: string;
  checkOut: string;
  numAdults: number;
  numChildren: number;
  numPets: number;
  petFeeAddon: CloudbedsItem | null;
  roomTypeID: string;
  hotelId: string;
  hotelConfig: HotelConfiguration | null | undefined;
  paymentProvider: PaymentProvider;
  /** A `rate_code_config.full_deposit` plan: the whole total is due at booking. */
  fullDeposit?: boolean;
}

export interface CloudbedsAvailabilityResponse {
  groups: CloudbedsRoomGroup[];
  discount: null;
  date_correction_details?: string;
}

export class CloudbedsReservationService implements IPMSReservationService {
  private client: CloudbedsClient;

  constructor(client: CloudbedsClient) {
    this.client = client;
  }

  /**
   * Converts a Cloudbeds rate entry into PMS-agnostic pricing shape.
   *
   * `base_rate` = sum of per-night rates from `roomRateDetailed`.
   *
   * `taxes` / `fees` = sum of all exclusive, rate-applicable charges applied
   * on top of `base_rate`. Inclusive taxes are already embedded in the nightly
   * rates and are not double-counted.
   *
   * amountType semantics (per Cloudbeds docs):
   *   percentage            – % of base rate (total accommodation amount)
   *   percentage_rate_based – % of base rate (rate-based variant, same result)
   *   fixed                 – fixed amount per room night:  × numNights
   *   fixed_per_person      – fixed per person per night:   × numPersons × numNights
   *                           uses amountAdult / amountChild when set
   *   fixed_per_accomodation – flat amount per accommodation (per stay)
   *   fixed_per_reservation  – flat amount per reservation  (per stay)
   *
   * A tax/fee with `dateRanges` uses each night's own amount (the check-in
   * night's for a per-stay amount). `taxRounding` (`rate_code_config.tax_rounding`)
   * is how each line comes to the cent: truncated (default) or to the nearest
   * cent, as the property's Cloudbeds folios show.
   */
  private mapRateToPricing(
    rate: CloudbedsRate,
    taxesAndFees: CloudbedsTaxOrFee[] = [],
    currency: string,
    numAdults = 1,
    numChildren = 0,
    taxRounding: CloudbedsTaxRounding = 'truncate',
  ): CloudbedsRoomGroup['pricing'] {
    const detailed = rate.roomRateDetailed ?? [];
    const baseRate = roundCurrency(
      detailed.reduce((sum, entry) => sum + Number(entry.rate ?? 0), 0),
    );
    const numNights = detailed.length || 1;
    const toCents =
      taxRounding === 'nearest' ? roundCurrency : truncateCurrency;
    // One amount per night for a dated tax/fee, else just `amount`.
    const amountsByNight = (taxOrFee: CloudbedsTaxOrFee): number[] =>
      taxOrFee.dateRanges?.length && detailed.length
        ? detailed.map((entry) => taxOrFeeAmountOn(taxOrFee, entry.date))
        : [parseFloat(taxOrFee.amount)];
    // A night's share of a percentage base, for amounts that change mid-stay.
    const nightShare = (index: number) =>
      baseRate > 0
        ? Number(detailed[index].rate ?? 0) / baseRate
        : 1 / detailed.length;

    // `amount`/`adultRate`/`childRate` are intentionally left unrounded here —
    // rounding these inputs before they're multiplied/divided compounds error
    // versus Cloudbeds, which rounds only the final tax/fee line amount. Each
    // branch below brings its `computed` result to the cent exactly once, with
    // `toCents`: by default `truncateCurrency`, as Cloudbeds drops everything
    // past the second decimal on the folios checked for #1652; The Marlo's
    // folios round to the nearest cent instead (`tax_rounding: 'nearest'`).
    // This makes Dextr's stored total equal Cloudbeds' folio exactly — no drift.
    // Two-pass computation: fees first, then taxes (which may reference fees
    // via `feesCharged`). This mirrors Cloudbeds' behaviour where a tax
    // configured with feesCharged is calculated on (baseRate + those fees).
    const feeItems = taxesAndFees.filter((t) => t.type === 'fee');
    const taxItems = taxesAndFees.filter((t) => t.type === 'tax');

    const computeAmount = (
      taxOrFee: CloudbedsTaxOrFee,
      percentageBase: number,
    ): number => {
      const nightly = amountsByNight(taxOrFee);
      // The check-in night's amount; the amount itself when not dated.
      const amount = nightly[0];
      const sameEveryNight = nightly.every((value) => value === amount);
      switch (taxOrFee.amountType) {
        case 'percentage':
        case 'percentage_rate_based':
          return toCents(
            sameEveryNight
              ? percentageBase * (amount / 100)
              : nightly.reduce(
                  (sum, value, index) =>
                    sum + percentageBase * nightShare(index) * (value / 100),
                  0,
                ),
          );
        case 'fixed':
          return toCents(
            sameEveryNight
              ? amount * numNights
              : nightly.reduce((sum, value) => sum + value, 0),
          );
        case 'fixed_per_person': {
          const perNight = (value: number) =>
            (taxOrFee.amountAdult ? parseFloat(taxOrFee.amountAdult) : value) *
              numAdults +
            (taxOrFee.amountChild ? parseFloat(taxOrFee.amountChild) : value) *
              numChildren;
          return toCents(
            sameEveryNight
              ? perNight(amount) * numNights
              : nightly.reduce((sum, value) => sum + perNight(value), 0),
          );
        }
        case 'fixed_per_accomodation':
        case 'fixed_per_reservation':
          return toCents(amount);
        default:
          logger.warn(
            'CloudbedsReservationService.mapRateToPricing: unsupported amountType, skipping',
            {
              taxID: taxOrFee.taxID,
              name: taxOrFee.name,
              amountType: taxOrFee.amountType,
            },
          );
          return 0;
      }
    };

    // Pass 1: compute fees and index by feeID
    const feeById = new Map<string, number>();
    let fees = 0;
    for (const fee of feeItems) {
      const computed = computeAmount(fee, baseRate);
      if (fee.feeID) feeById.set(fee.feeID, computed);
      fees += computed;
    }

    // Pass 2: compute taxes — include referenced fee amounts in the base
    let taxes = 0;
    for (const tax of taxItems) {
      let taxBase = baseRate;
      if (tax.feesCharged?.length) {
        for (const feeId of tax.feesCharged) {
          taxBase += feeById.get(feeId) ?? 0;
        }
      }
      taxes += computeAmount(tax, taxBase);
    }
    taxes = roundCurrency(taxes);
    fees = roundCurrency(fees);
    const totalAmount = roundCurrency(baseRate + taxes + fees);

    return {
      base_rate: baseRate,
      taxes,
      fees,
      total_amount: totalAmount,
      amountCharged: totalAmount, // overridden later by applyInitialDepositPolicy
      stay_dates: detailed.map((entry) => ({
        date: entry.date,
        rate_amount: roundCurrency(Number(entry.rate ?? 0)),
        total_amount: roundCurrency(Number(entry.rate ?? 0)),
      })),
      currency,
    };
  }

  /**
   * Fetches and returns only the taxes/fees that apply exclusively on top of
   * room rates (i.e. `availableFor` includes "rate" (i.e. taxes and fees applicable for reservations) and
   * `inclusiveOrExclusive === "exclusive"`).
   * List of availableFor values:
   * - product: Items
   * - rate: Reservations
   * - fee: Fees -- this tax is charged on top of some fees
   * - custom_item: Custom item - this tax was charged for a custom item
   */
  private async fetchTaxesAndFees(
    propertyID: string,
    apiToken: string,
    hotelId: string,
    excludeTaxFeeIds: string[] = [],
    includeTaxFeeIds: string[] = [],
  ): Promise<CloudbedsTaxOrFee[]> {
    try {
      const all = await this.client.getTaxesAndFees(
        {
          propertyID,
          includeCustomItemTaxes: true,
          includeDeleted: false,
          includeExpired: false,
        },
        { apiToken, hotelId },
      );
      // TODO: Map this to the fee ID when multiple hotels are onboarded, since each hotel
      // can have different names for pet fees
      const PET_FEE_PATTERN = /\bpet[\s_-]*fee\b/i;
      // rate_code_config.exclude_tax_fee_ids: listed as active, never charged.
      // Typed ("tax:<taxID>" / "fee:<feeID>") so a tax and a fee sharing an id
      // number are told apart.
      const excluded = new Set(excludeTaxFeeIds);
      // rate_code_config.include_tax_fee_ids: listed for products only, yet
      // charged on rooms by the property's folios and booking engine.
      const included = new Set(includeTaxFeeIds);
      const idOf = (t: CloudbedsTaxOrFee) =>
        t.type === 'fee' ? `fee:${t.feeID}` : `${t.type}:${t.taxID}`;
      return all.filter(
        (t) =>
          t.inclusiveOrExclusive === 'exclusive' &&
          ((Array.isArray(t.availableFor) && t.availableFor.includes('rate')) ||
            included.has(idOf(t))) &&
          !PET_FEE_PATTERN.test(t.name ?? '') &&
          !excluded.has(idOf(t)),
      );
    } catch (error) {
      logger.error(
        'CloudbedsReservationService.fetchTaxesAndFees: failed, taxes will default to 0',
        {
          propertyID,
          hotelId,
          error: (error as Error).message,
        },
      );
      return [];
    }
  }

  /**
   * Fetches the total price of the pet-fee item from Cloudbeds `GET /getItems`.
   *
   * The item is the one whose `itemID` is `cloudbedsItemId`
   * (`pet_fee_configuration.cloudbeds_item_id`) when the hotel set one, else
   * the first one named like "Pet Fee" (case-insensitive).
   * Uses `grandTotal` (price + item-level taxes/fees) when the API returns it,
   * falling back to the base `price` when `grandTotal` is null.
   * Returns `null` on failure or when no matching item exists.
   */
  private async fetchPetFeeItem(
    propertyID: string,
    apiToken: string,
    hotelId: string,
    cloudbedsItemId?: string | null,
  ): Promise<CloudbedsItem | null> {
    try {
      const items = await this.client.getItems(
        { propertyID },
        { apiToken, hotelId },
      );
      if (cloudbedsItemId) {
        const configured = items.find(
          (item) => String(item.itemID) === cloudbedsItemId,
        );
        if (!configured) {
          logger.warn(
            'CloudbedsReservationService.fetchPetFeeItem: the configured pet fee item is not in Cloudbeds',
            { propertyID, hotelId, cloudbeds_item_id: cloudbedsItemId },
          );
        }
        return configured ?? null;
      }
      const petItem = items.find((item) =>
        /\bpet[\s_-]*fee\b/i.test(item.name.trim()),
      );
      if (!petItem) return null;
      return petItem;
    } catch (error) {
      logger.error('CloudbedsReservationService.fetchPetFeeItem: failed', {
        propertyID,
        hotelId,
        error: (error as Error)?.message,
      });
      return null;
    }
  }

  /**
   * Applies the pet fee to a pricing snapshot and returns the updated pricing.
   *
   * Fee resolution order:
   * 1. If `hotelConfig.pet_fee_configuration` is set, the configured strategy
   *    determines the fee amount (per-night-per-pet, flat fee, etc.).
   * 2. Otherwise the Cloudbeds item price is applied as a flat fee per pet
   *    (`petFeeItemPrice × numPets`).
   *
   * The result is added to `fees`; `total_amount` is recalculated as
   * `base_rate + taxes + fees`.
   */
  private applyPetFee(
    pricing: CloudbedsRoomGroup['pricing'],
    startDate: string,
    endDate: string,
    roomTypeID: string,
    numPets: number,
    petFeeAddon: CloudbedsItem | null,
    hotelId: string,
    hotelConfig?: HotelConfiguration | null,
  ): CloudbedsRoomGroup['pricing'] {
    if (numPets <= 0) return pricing;

    let petFeeAmount = 0;

    const strategy = getPetFeeStrategy(
      hotelId,
      hotelConfig?.pet_fee_configuration,
      roomTypeID,
    );
    // If a pet fee strategy is configured in Dextr, use it to calculate the pet fee. Else, use the pet fee addon returned by Cloudbeds.
    if (strategy) {
      const quoteAdapter: CloudbedsPetFeeQuote = {
        check_in: startDate,
        check_out: endDate,
        unit_group_id: roomTypeID,
        base_rate: pricing.base_rate,
        taxes: pricing.taxes,
        fees: pricing.fees,
        total_amount: pricing.total_amount,
        amountCharged: pricing.total_amount,
      };
      strategy.validatePetCount(numPets);
      petFeeAmount = roundCurrency(
        strategy.calculatePetFee(quoteAdapter, numPets) || 0,
      );
    } else if (petFeeAddon) {
      // If a pet fee addon is returned by Cloudbeds, use it to calculate the pet fee. Use it as a flat fee per reservation.
      const petFeeItemPrice = petFeeAddon.grandTotal ?? petFeeAddon.price;
      petFeeAmount = roundCurrency(petFeeItemPrice);
    }

    if (petFeeAmount <= 0) return pricing;

    logger.info('CloudbedsReservationService.applyPetFee: applying pet fee', {
      hotelId,
      numPets,
      petFeeAmount,
      source: strategy ? 'pet_fee_configuration' : 'cloudbeds_items',
    });

    const fees = roundCurrency(pricing.fees + petFeeAmount);
    const total_amount = roundCurrency(
      pricing.base_rate + pricing.taxes + fees,
    );
    return { ...pricing, fees, total_amount };
  }

  /**
   * Applies the hotel's initial deposit policy to a quote and returns the
   * adjusted `amountCharged`.
   *
   * Resolution:
   * 1. If the policy is disabled or has no tiers, `amountCharged` stays equal
   *    to `total_amount` (full charge).
   * 2. The first matching tier (by night count) sets `amountCharged`.
   * 3. `amountCharged` is capped at `total_amount`.
   *
   * Value=0 (PERCENTAGE or FLAT) results in amountCharged=0, enabling the
   * card-only setup flow when the payment provider supports autocharge.
   */
  private applyInitialDepositPolicy(
    quote: PMSQuote,
    checkIn: string,
    checkOut: string,
    policy: InitialDepositPolicy | null | undefined,
    paymentProvider: PaymentProvider,
  ): PMSQuote {
    if (paymentProvider === PaymentProvider.NOT_APPLICABLE) {
      quote.amountCharged = 0;
      logger.info(
        'CloudbedsReservationService.applyInitialDepositPolicy: Payment provider is NOT_APPLICABLE, setting amountCharged to 0',
      );
      return quote;
    }

    if (!policy?.enabled || !policy.tiers?.length) {
      return quote;
    }

    const nights = dayjs(checkOut).diff(dayjs(checkIn), 'day');
    const matchedTier = policy.tiers.find((tier) => {
      const meetsMin = nights >= tier.min_nights;
      const meetsMax = tier.max_nights == null || nights <= tier.max_nights;
      return meetsMin && meetsMax;
    });

    if (!matchedTier) {
      logger.info(
        'CloudbedsReservationService.applyInitialDepositPolicy: No matching tier',
        { nights },
      );
      return quote;
    }

    let depositAmount: number | undefined;

    switch (matchedTier.deposit_type) {
      case DepositType.PERCENTAGE: {
        const pct = matchedTier.value;
        if (pct == null) {
          logger.info(
            'CloudbedsReservationService.applyInitialDepositPolicy: PERCENTAGE tier missing value',
            { nights },
          );
          return quote;
        }
        depositAmount = roundCurrency((quote.total_amount * pct) / 100);
        logger.info(
          'CloudbedsReservationService.applyInitialDepositPolicy: applying percentage deposit',
          {
            nights,
            pct,
            total_amount: quote.total_amount,
            depositAmount,
          },
        );
        break;
      }
      case DepositType.FLAT: {
        const flat = matchedTier.value;
        if (flat == null) {
          logger.info(
            'CloudbedsReservationService.applyInitialDepositPolicy: FLAT tier missing value',
            { nights },
          );
          return quote;
        }
        depositAmount = roundCurrency(flat);
        logger.info(
          'CloudbedsReservationService.applyInitialDepositPolicy: applying flat deposit',
          {
            nights,
            flat,
            depositAmount,
          },
        );
        break;
      }
      default:
        logger.info(
          `CloudbedsReservationService.applyInitialDepositPolicy: deposit_type "${matchedTier.deposit_type}" not yet supported`,
          { nights },
        );
        return quote;
    }

    if (depositAmount == null) {
      return quote;
    }

    quote.amountCharged = roundCurrency(
      Math.min(depositAmount, quote.total_amount),
    );
    return quote;
  }

  // ========== ROOM INFO ==========

  async getRoomsInfo(
    businessId: string,
  ): Promise<{ rooms: CloudbedsRoomInfo[]; note: string }> {
    const hotel = await hotelService.getHotelByBusinessId(businessId);
    if (!hotel) {
      throw new NoDataError(
        `CloudbedsReservationService.getRoomsInfo: Hotel not found for business_id ${businessId}`,
      );
    }
    const { propertyID, apiToken, hotelId } =
      await resolveCloudbedsCredentials(hotel);

    const query = validateGetRoomTypesCatalogQuery({ propertyIDs: propertyID });
    const data = await this.client.getRoomTypesCatalog(query, {
      apiToken,
      hotelId,
    });

    const note =
      'This is static room type information only. To check if rooms are available for specific dates, you must call the availability tool.';
    // Cloudbeds' adultsIncluded/childrenIncluded count guests covered by the
    // base rate before extra-person fees, not a maximum occupancy cap — Cloudbeds
    // has no such field, so we can't populate max_adults/max_children here.
    const roomInfo: CloudbedsRoomInfo[] = data.map((rt) => ({
      room_id: rt.roomTypeID,
      room_name: rt.roomTypeName,
      room_code: rt.roomTypeNameShort,
      description: rt.roomTypeDescription,
      max_occupancy: rt.maxGuests,
    }));
    return { rooms: roomInfo, note };
  }

  async getRoomTypeMap(businessId: string): Promise<Map<string, string>> {
    const roomsInfo = await this.getRoomsInfo(businessId);
    const rooms = roomsInfo.rooms;
    return new Map(rooms.map((r) => [String(r.room_id), r.room_name]));
  }

  // ========== AVAILABILITY ==========

  /**
   * Single entry point for all rate → pricing → deposit computation.
   *
   * Combines three steps that always run together:
   * 1. `mapRateToPricing`   — converts raw Cloudbeds rate to structured pricing
   * 2. `applyPetFee`        — adds pet fee when pets are present
   * 3. `applyInitialDepositPolicy` — computes `amountCharged` from the hotel's deposit policy
   *
   * Returns a fully populated `PMSQuote` ready to use in both availability
   * and quote responses. Extra fields (e.g. `room_type_id`) can be merged
   * in by the caller.
   */
  private computePricing({
    rate,
    taxesAndFees,
    currency,
    checkIn,
    checkOut,
    numAdults,
    numChildren,
    numPets,
    petFeeAddon,
    roomTypeID,
    hotelId,
    hotelConfig,
    paymentProvider,
    fullDeposit = false,
  }: CloudbedsPricingInput): CloudbedsRoomGroup['pricing'] {
    // Some hotels have room-type-specific taxes/fees, so we filter by room type when the hotel is in the configured list. Otherwise we apply all rate-applicable taxes/fees.
    const shouldFilterByRoomType =
      config.CLOUDBEDS_ROOM_TYPE_TAX_FILTER_HOTEL_IDS.includes(hotelId);
    const applicableTaxesAndFees = shouldFilterByRoomType
      ? taxesAndFees.filter(
          (t) =>
            !t.isRoomTypeRestricted ||
            t.roomTypes.some((rt) => rt.roomTypeID === roomTypeID),
        )
      : taxesAndFees;
    let pricing = this.mapRateToPricing(
      rate,
      applicableTaxesAndFees,
      currency,
      numAdults,
      numChildren,
      hotelConfig?.rate_code_config?.tax_rounding,
    );
    if (numPets > 0) {
      pricing = this.applyPetFee(
        pricing,
        checkIn,
        checkOut,
        roomTypeID,
        numPets,
        petFeeAddon,
        hotelId,
        hotelConfig,
      );
    }

    const quote: PMSQuote = {
      base_rate: pricing.base_rate,
      taxes: pricing.taxes,
      fees: pricing.fees,
      total_amount: pricing.total_amount,
      amountCharged: pricing.total_amount,
      raw_response: rate,
      pricing,
    };
    const { amountCharged } = this.applyInitialDepositPolicy(
      quote,
      checkIn,
      checkOut,
      hotelConfig?.initial_deposit_policy,
      paymentProvider,
    );
    // Like StayNTouch's full_deposit rate codes, bypasses the deposit tiers.
    const dueNow =
      fullDeposit && paymentProvider !== PaymentProvider.NOT_APPLICABLE
        ? pricing.total_amount
        : amountCharged;
    return { ...pricing, amountCharged: roundCurrency(dueNow || 0) };
  }

  /**
   * Fetches available room types and per-room-type pricing for a date
   * range / occupancy. Returns a structure compatible with the other PMS
   * integrations so `roomReservationService` can consume it unchanged.
   */
  async getRoomAvailabilityWithQuote(
    availabilityParams: GetSingleRoomAvailabilityRequestParams,
    _phoneNumber: string,
    hotelPhoneNumber: string,
  ): Promise<CloudbedsAvailabilityResponse> {
    return this.getRoomAvailabilityWithQuoteCore(
      availabilityParams,
      hotelPhoneNumber,
      (query, ctx) => this.client.getRoomTypes(query, ctx),
      'getRoomAvailabilityWithQuote',
    );
  }

  /**
   * Same as {@link getRoomAvailabilityWithQuote}, but sources room types from
   * `getAvailableRoomTypes` instead of `getRoomTypes`. Cloudbeds support's
   * recommended workaround for a Cloudbeds bug where `getRoomTypes`
   * intermittently errors for same-day check-ins. Not part of
   * `IPMSReservationService` — used internally to back
   * {@link getRoomAvailabilityWithQuoteLiteV2}.
   */
  async getRoomAvailabilityWithQuoteV2(
    availabilityParams: GetSingleRoomAvailabilityRequestParams,
    _phoneNumber: string,
    hotelPhoneNumber: string,
  ): Promise<CloudbedsAvailabilityResponse> {
    return this.getRoomAvailabilityWithQuoteCore(
      availabilityParams,
      hotelPhoneNumber,
      (query, ctx) => this.client.getAvailableRoomTypes(query, ctx),
      'getRoomAvailabilityWithQuoteV2',
    );
  }

  private async getRoomAvailabilityWithQuoteCore(
    availabilityParams: GetSingleRoomAvailabilityRequestParams,
    hotelPhoneNumber: string,
    fetchRoomTypes: CloudbedsClient['getRoomTypes'],
    logContext: string,
  ): Promise<CloudbedsAvailabilityResponse> {
    let {
      start_date,
      end_date,
      num_adults,
      num_children = 0,
      num_pets = 0,
    } = availabilityParams;

    const hotel =
      await hotelService.getHotelByAssistantPhoneNumber(hotelPhoneNumber);
    if (!hotel) {
      throw new NoDataError(
        `CloudbedsReservationService.${logContext}: Hotel not found for phone ${hotelPhoneNumber}`,
      );
    }
    const currency = hotel.currency;
    const credentials = await resolveCloudbedsCredentials(hotel);
    const { propertyID, apiToken, hotelId } = credentials;

    const hotelConfig =
      await hotelConfigurationService.getHotelConfigurationByHotelId(hotel.id);
    const dateResult = validateAndCorrectDates(
      start_date,
      end_date,
      hotel.timezone,
      hotelConfig,
    );
    start_date = dateResult.start_date;
    end_date = dateResult.end_date;
    const dateCorrectionDetails = dateResult.dateCorrectionDetails;

    const publicRatePlans = publicRatePlanSettings(
      hotelConfig?.rate_code_config,
    );
    const promoCode = this.resolvePromoCode(
      publicRatePlans,
      availabilityParams.promo_code,
      hotelId,
      logContext,
    );
    const roomTypesQuery = {
      propertyIDs: propertyID,
      startDate: start_date,
      endDate: end_date,
      adults: num_adults,
      children: num_children,
    };
    const [availabilityResponse, taxesAndFees, petFeeAddon] = await Promise.all(
      [
        publicRatePlans
          ? this.fetchRatePlanRows(
              roomTypesQuery,
              { apiToken, hotelId },
              promoCode,
            )
          : fetchRoomTypes(validateGetRoomTypesQuery(roomTypesQuery), {
              apiToken,
              hotelId,
            }),
        this.fetchTaxesAndFees(
          propertyID,
          apiToken,
          hotelId,
          hotelConfig?.rate_code_config?.exclude_tax_fee_ids,
          hotelConfig?.rate_code_config?.include_tax_fee_ids,
        ),
        num_pets > 0
          ? this.fetchPetFeeItem(
              propertyID,
              apiToken,
              hotelId,
              hotelConfig?.pet_fee_configuration?.cloudbeds_item_id,
            )
          : Promise.resolve(null),
      ],
    );

    const availableRoomTypes: CloudbedsRoomType[] = availabilityResponse.filter(
      (info) => info.roomsAvailable > 0,
    );

    if (availableRoomTypes.length === 0) {
      logger.info(
        `CloudbedsReservationService.${logContext}: No availability`,
        {
          start_date,
          end_date,
          hotelId,
        },
      );
      return {
        groups: [],
        discount: null,
        ...(dateCorrectionDetails && {
          date_correction_details: dateCorrectionDetails,
        }),
      };
    }

    const AvailabilityWithRatePromises = publicRatePlans
      ? this.priceOnPublicRatePlans(
          availableRoomTypes as CloudbedsRoomTypeRatePlan[],
          { startDate: start_date, endDate: end_date },
          publicRatePlans,
          promoCode,
          {
            taxesAndFees,
            currency,
            checkIn: start_date,
            checkOut: end_date,
            numAdults: num_adults,
            numChildren: num_children,
            numPets: num_pets,
            petFeeAddon,
            hotelId,
            hotelConfig,
            paymentProvider: hotel.payment_provider,
          },
          logContext,
        )
      : availableRoomTypes.map(
          async (rt): Promise<CloudbedsRoomGroup | null> => {
            try {
              const rate = await this.client.getRate(
                validateGetRateQuery({
                  propertyID,
                  roomTypeID: rt.roomTypeID,
                  startDate: start_date,
                  endDate: end_date,
                  adults: num_adults,
                  children: num_children,
                  detailedRates: true, // fetches the rate for each night of the stay
                }),
                { apiToken, hotelId },
              );

              if (!rate) return null;

              const pricing = this.computePricing({
                rate,
                taxesAndFees,
                currency,
                checkIn: start_date,
                checkOut: end_date,
                numAdults: num_adults,
                numChildren: num_children,
                numPets: num_pets,
                petFeeAddon,
                roomTypeID: rt.roomTypeID,
                hotelId,
                hotelConfig,
                paymentProvider: hotel.payment_provider,
              });

              return {
                room_id: rt.roomTypeID,
                room_name: rt.roomTypeName,
                available_units: rt.roomsAvailable,
                deposit_rule_info: {},
                cancel_rule_info: {},
                pricing,
                raw_response: rate,
              };
            } catch (error) {
              logger.error(
                `CloudbedsReservationService.${logContext}: getRate failed`,
                {
                  roomTypeID: rt.roomTypeID,
                  error: (error as Error).message,
                },
              );
              return null;
            }
          },
        );

    const AvailabilityWithRateResponses = (
      await Promise.all(AvailabilityWithRatePromises)
    ).filter((g): g is CloudbedsRoomGroup => g !== null);

    if (hotel.payment_provider === PaymentProvider.NOT_APPLICABLE) {
      for (const group of AvailabilityWithRateResponses) {
        if (group.pricing) {
          group.pricing.amountCharged = 0;
        }
      }
    }

    logKpi({
      stat: KpiStat.CloudbedsReservationAvailabilityRequested,
      value: 1,
      contextName: 'cloudbedsReservationService',
      clientId: hotelId,
    });

    return {
      groups: AvailabilityWithRateResponses,
      discount: null,
      ...(dateCorrectionDetails && {
        date_correction_details: dateCorrectionDetails,
      }),
    };
  }

  /**
   * Prices each room type on the rate plan {@link selectPublicRatePlan} picks
   * from its `getAvailableRoomTypes` rows (`rate_code_config.public_rate_plans`).
   * The plan's nightly rates go through `computePricing` like a `getRate`
   * rate, so taxes, fees, the pet fee and the deposit are worked out on the
   * plan's price, and no `getRate` call is made. A room type with no plan
   * bookable for the whole stay is left out.
   */
  private priceOnPublicRatePlans(
    rows: CloudbedsRoomTypeRatePlan[],
    stay: CloudbedsStay,
    settings: PublicRatePlanSettings,
    promoCode: string | null,
    pricingInput: Omit<CloudbedsPricingInput, 'rate' | 'roomTypeID'>,
    logContext: string,
  ): (CloudbedsRoomGroup | null)[] {
    const rowsByRoomType = new Map<string, CloudbedsRoomTypeRatePlan[]>();
    for (const row of rows) {
      rowsByRoomType.set(row.roomTypeID, [
        ...(rowsByRoomType.get(row.roomTypeID) ?? []),
        row,
      ]);
    }
    return [...rowsByRoomType.entries()].map(([roomTypeID, typeRows]) => {
      try {
        const selections = settings.quoteAllRatePlans
          ? listPublicRatePlans(typeRows, stay, settings)
          : [selectPublicRatePlan(typeRows, stay, settings)].filter(
              (selection): selection is CloudbedsRatePlanSelection =>
                selection !== null,
            );
        const [selection] = selections;
        if (!selection) {
          logger.info(
            `CloudbedsReservationService.${logContext}: no public rate plan covers the stay`,
            {
              roomTypeID,
              ratePlans: typeRows.map((row) => row.ratePlanNamePublic),
              hotelId: pricingInput.hotelId,
            },
          );
          return null;
        }
        const priced = (plan: CloudbedsRatePlanSelection) =>
          this.computePricing({
            ...pricingInput,
            rate: toCloudbedsRate(plan),
            roomTypeID,
            fullDeposit: isFullDepositRatePlan(
              settings.fullDepositRatePlans,
              plan.row.ratePlanNamePublic,
            ),
          });
        const pricing = priced(selection);
        const ratePlan = this.toQuotedRatePlan(selection, promoCode, settings);
        const rate = toCloudbedsRate(selection);
        return {
          room_id: roomTypeID,
          room_name: selection.row.roomTypeName,
          available_units: selection.row.roomsAvailable,
          deposit_rule_info: {},
          cancel_rule_info: {},
          pricing,
          raw_response: rate,
          rate_plan: ratePlan,
          ...(settings.quoteAllRatePlans && {
            rate_plan_options: selections.map((plan, index) =>
              index === 0
                ? { rate_plan: ratePlan, pricing }
                : {
                    rate_plan: this.toQuotedRatePlan(plan, null, settings),
                    pricing: priced(plan),
                  },
            ),
          }),
        };
      } catch (error) {
        logger.error(
          `CloudbedsReservationService.${logContext}: pricing a public rate plan failed`,
          { roomTypeID, error: (error as Error).message },
        );
        return null;
      }
    });
  }

  /**
   * With `quote_all_rate_plans` the agent sends `rate_code` back to choose the
   * plan, so it is the plan's name as spoken: trimmed and single-spaced.
   */
  private toQuotedRatePlan(
    selection: CloudbedsRatePlanSelection,
    checkedPromoCode: string | null,
    settings: PublicRatePlanSettings,
  ): CloudbedsQuotedRatePlan {
    const name = selection.row.ratePlanNamePublic;
    return {
      rate_id: selection.row.roomRateID,
      rate_code: selection.isDefault
        ? null
        : settings.quoteAllRatePlans
          ? ratePlanDisplayName(name)
          : name,
      standard_total: selection.standardTotal,
      ...(selection.promoCode && { promo_code: selection.promoCode }),
      ...(checkedPromoCode &&
        !selection.promoCode && {
          promo_code_not_applied: {
            promo_code: checkedPromoCode,
            rate_code: selection.bestPromoOffer?.row.ratePlanNamePublic ?? null,
          },
        }),
    };
  }

  /**
   * The guest's promo code as the hotel spells it, when the hotel quotes
   * public rate plans and allows that code (`rate_code_config.promo_codes`).
   * Any other code is ignored (logged), and the guest is quoted as without one.
   */
  private resolvePromoCode(
    settings: PublicRatePlanSettings | null,
    requested: string | null | undefined,
    hotelId: string,
    logContext: string,
  ): string | null {
    if (!requested?.trim()) return null;
    const promoCode = settings ? allowedPromoCode(settings, requested) : null;
    if (!promoCode) {
      logger.info(
        `CloudbedsReservationService.${logContext}: promo code ignored; the hotel does not allow it`,
        { promo_code: requested, hotelId },
      );
    }
    return promoCode;
  }

  /**
   * Every rate plan row Cloudbeds sells for the stay and occupancy: the
   * public plans, plus the plans of `promoCode` (an allowed code), which
   * Cloudbeds only returns for a call that sends the code.
   */
  private async fetchRatePlanRows(
    query: CloudbedsGetRoomTypesQuery,
    ctx: { apiToken: string; hotelId: string },
    promoCode: string | null,
  ): Promise<CloudbedsRoomTypeRatePlan[]> {
    const validatedQuery = validateGetAvailableRoomTypesQuery(query);
    const [publicRows, promoRows] = await Promise.all([
      this.client.getAvailableRoomTypesWithRatePlans(validatedQuery, ctx),
      promoCode
        ? this.promoCodeRows(validatedQuery, ctx, promoCode)
        : Promise.resolve([]),
    ]);
    return mergePromoRows(publicRows, promoRows);
  }

  /**
   * The rate plan rows of an allowed promo code. Cloudbeds refuses the whole
   * call for a code it doesn't know or no longer sells ("Promo code … not
   * found"); that leaves the stay with no promo rows, so it is quoted (and
   * re-checked at booking) on the public plans instead of failing.
   */
  private async promoCodeRows(
    query: CloudbedsGetRoomTypesQuery,
    ctx: { apiToken: string; hotelId: string },
    promoCode: string,
  ): Promise<CloudbedsRoomTypeRatePlan[]> {
    try {
      return await this.client.getAvailableRoomTypesWithRatePlans(
        query,
        ctx,
        promoCode,
      );
    } catch (error) {
      logger.warn(
        'CloudbedsReservationService.promoCodeRows: Cloudbeds refused the promo code; quoting the public rate plans',
        {
          hotelId: ctx.hotelId,
          promo_code: promoCode,
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return [];
    }
  }

  /**
   * Simplified natural-language availability response matching the tone
   * used by other PMS integrations. One sentence per available room type.
   */
  async getRoomAvailabilityWithQuoteLite(
    availabilityParams: GetSingleRoomAvailabilityRequestParams,
    phoneNumber: string,
    hotelPhoneNumber: string,
  ): Promise<{
    groups: Array<Record<string, string>>;
    discount: null;
    message?: string;
    date_correction_details?: string;
  }> {
    return this.getRoomAvailabilityWithQuoteLiteCore(
      availabilityParams,
      phoneNumber,
      hotelPhoneNumber,
      (params, ph, hph) => this.getRoomAvailabilityWithQuote(params, ph, hph),
      'getRoomAvailabilityWithQuoteLite',
    );
  }

  /**
   * Same as {@link getRoomAvailabilityWithQuoteLite}, but sources room types
   * from `getAvailableRoomTypes` instead of `getRoomTypes` (via
   * {@link getRoomAvailabilityWithQuoteV2}). Cloudbeds support's recommended
   * workaround for a Cloudbeds bug where `getRoomTypes` intermittently
   * errors for same-day check-ins.
   */
  async getRoomAvailabilityWithQuoteLiteV2(
    availabilityParams: GetSingleRoomAvailabilityRequestParams,
    phoneNumber: string,
    hotelPhoneNumber: string,
  ): Promise<{
    groups: Array<Record<string, string>>;
    discount: null;
    message?: string;
    date_correction_details?: string;
  }> {
    return this.getRoomAvailabilityWithQuoteLiteCore(
      availabilityParams,
      phoneNumber,
      hotelPhoneNumber,
      (params, ph, hph) => this.getRoomAvailabilityWithQuoteV2(params, ph, hph),
      'getRoomAvailabilityWithQuoteLiteV2',
    );
  }

  private async getRoomAvailabilityWithQuoteLiteCore(
    availabilityParams: GetSingleRoomAvailabilityRequestParams,
    phoneNumber: string,
    hotelPhoneNumber: string,
    fetchQuote: (
      params: GetSingleRoomAvailabilityRequestParams,
      phoneNumber: string,
      hotelPhoneNumber: string,
    ) => Promise<CloudbedsAvailabilityResponse>,
    logContext: string,
  ): Promise<{
    groups: Array<Record<string, string>>;
    discount: null;
    message?: string;
    date_correction_details?: string;
  }> {
    const hotel =
      await hotelService.getHotelByAssistantPhoneNumber(hotelPhoneNumber);
    if (!hotel) {
      throw new NoDataError(
        `CloudbedsReservationService.${logContext}: Hotel not found for phone ${hotelPhoneNumber}`,
      );
    }

    const hotelConfig =
      await hotelConfigurationService.getHotelConfigurationByHotelId(hotel.id);
    const dateResult = validateAndCorrectDates(
      availabilityParams.start_date,
      availabilityParams.end_date,
      hotel.timezone,
      hotelConfig,
    );
    const correctedParams = {
      ...availabilityParams,
      start_date: dateResult.start_date,
      end_date: dateResult.end_date,
    };
    const dateCorrectionDetails = dateResult.dateCorrectionDetails;

    const availabilityResponse = await fetchQuote(
      correctedParams,
      phoneNumber,
      hotelPhoneNumber,
    );

    const {
      start_date,
      end_date,
      num_adults,
      num_children = 0,
    } = correctedParams;
    const nights = Math.max(1, dayjs(end_date).diff(dayjs(start_date), 'day'));
    const adultsText = num_adults === 1 ? '1 adult' : `${num_adults} adults`;
    const childrenText =
      num_children === 1 ? '1 child' : `${num_children} children`;
    const isNoPayment =
      hotel.payment_provider === PaymentProvider.NOT_APPLICABLE;

    if (availabilityResponse.groups.length === 0) {
      return {
        groups: [],
        discount: null,
        message: `No rooms are available for ${adultsText} and ${childrenText} with check-in on ${liteStayDate(start_date)} and check-out on ${liteStayDate(end_date)}. Please try different dates or occupancy.`,
        ...(dateCorrectionDetails && {
          date_correction_details: dateCorrectionDetails,
        }),
      };
    }

    const fridayNight = liteFridayNight(start_date, end_date);
    const groups = availabilityResponse.groups.map((group) => {
      const { base_rate, taxes, total_amount, amountCharged, currency, fees } =
        group.pricing;
      const units = ` ${group.available_units} unit${group.available_units === 1 ? ' is' : 's are'} available for these dates.`;
      if (group.rate_plan_options) {
        const description = `For ${adultsText} and ${childrenText}, with check-in on ${liteStayDate(start_date)} and check-out on ${liteStayDate(end_date)}, the ${group.room_name} (room_id: ${group.room_id}) can be booked for ${nights} night${nights > 1 ? 's' : ''}${liteRatePlanOptionsText(currency, group.rate_plan_options, group.rate_plan?.standard_total, isNoPayment)}${fridayNight}${units}`;
        return { [group.room_name]: description };
      }
      const effectiveDeposit = isNoPayment ? 0 : amountCharged;
      let description = `For ${adultsText} and ${childrenText}, with check-in on ${liteStayDate(start_date)} and check-out on ${liteStayDate(end_date)}, the ${group.room_name} (room_id: ${group.room_id}) has a base rate of ${formatCurrencyAmount(currency, base_rate)} for ${nights} night${nights > 1 ? 's' : ''}, taxes of ${formatCurrencyAmount(currency, taxes)}, fees of ${formatCurrencyAmount(currency, fees)}, and a total of ${formatCurrencyAmount(currency, total_amount)}.`;
      description += liteRatePlanText(currency, group.rate_plan);
      description += liteNightlyRates(currency, group.pricing.stay_dates);
      description += fridayNight;
      description += units;
      if (!isNoPayment) {
        description += ` The initial deposit to secure the reservation is ${formatCurrencyAmount(currency, effectiveDeposit)}.`;
      } else {
        description += ` No payment is required to secure this reservation.`;
      }
      return { [group.room_name]: description };
    });

    return {
      groups,
      discount: null,
      ...(dateCorrectionDetails && {
        date_correction_details: dateCorrectionDetails,
      }),
    };
  }

  async getMultiRoomAvailabilityWithQuote(
    availabilityParams: GetAvailabilityRequestParams,
    phoneNumber: string,
    hotelPhoneNumber: string,
  ): Promise<CloudbedsAvailabilityResponse> {
    try {
      // TODO: Some hotels adjust room rates based on occupancy (num_adults / num_children).
      // For now we default to 1 adult / 0 children for multi-room availability;
      // revisit when per-room occupancy pricing is needed.
      const singleRoomParams: GetSingleRoomAvailabilityRequestParams = {
        ...availabilityParams,
        num_adults: 1,
        num_children: 0,
      };

      return await this.getRoomAvailabilityWithQuote(
        singleRoomParams,
        phoneNumber,
        hotelPhoneNumber,
      );
    } catch (error) {
      logger.error(
        'CloudbedsReservationService.getMultiRoomAvailabilityWithQuote: Error fetching availability',
        { error },
      );
      throw error;
    }
  }

  async getMultiRoomAvailabilityWithQuoteLite(
    availabilityParams: GetAvailabilityRequestParams,
    phoneNumber: string,
    hotelPhoneNumber: string,
  ): Promise<{
    groups: Array<Record<string, string>>;
    discount: null;
    message?: string;
    date_correction_details?: string;
  }> {
    return this.getMultiRoomAvailabilityWithQuoteLiteCore(
      availabilityParams,
      phoneNumber,
      hotelPhoneNumber,
      (params, ph, hph) => this.getRoomAvailabilityWithQuote(params, ph, hph),
      'getMultiRoomAvailabilityWithQuoteLite',
    );
  }

  /**
   * Same as {@link getMultiRoomAvailabilityWithQuoteLite}, but sources room
   * types from `getAvailableRoomTypes` instead of `getRoomTypes` (via
   * {@link getRoomAvailabilityWithQuoteV2}). Cloudbeds support's recommended
   * workaround for a Cloudbeds bug where `getRoomTypes` intermittently
   * errors for same-day check-ins.
   */
  async getMultiRoomAvailabilityWithQuoteLiteV2(
    availabilityParams: GetAvailabilityRequestParams,
    phoneNumber: string,
    hotelPhoneNumber: string,
  ): Promise<{
    groups: Array<Record<string, string>>;
    discount: null;
    message?: string;
    date_correction_details?: string;
  }> {
    return this.getMultiRoomAvailabilityWithQuoteLiteCore(
      availabilityParams,
      phoneNumber,
      hotelPhoneNumber,
      (params, ph, hph) => this.getRoomAvailabilityWithQuoteV2(params, ph, hph),
      'getMultiRoomAvailabilityWithQuoteLiteV2',
    );
  }

  private async getMultiRoomAvailabilityWithQuoteLiteCore(
    availabilityParams: GetAvailabilityRequestParams,
    phoneNumber: string,
    hotelPhoneNumber: string,
    fetchQuote: (
      params: GetSingleRoomAvailabilityRequestParams,
      phoneNumber: string,
      hotelPhoneNumber: string,
    ) => Promise<CloudbedsAvailabilityResponse>,
    logContext: string,
  ): Promise<{
    groups: Array<Record<string, string>>;
    discount: null;
    message?: string;
    date_correction_details?: string;
  }> {
    const singleRoomParams: GetSingleRoomAvailabilityRequestParams = {
      ...availabilityParams,
      num_adults: 1,
      num_children: 0,
    };

    const hotel =
      await hotelService.getHotelByAssistantPhoneNumber(hotelPhoneNumber);
    if (!hotel) {
      throw new NoDataError(
        `CloudbedsReservationService.${logContext}: Hotel not found for phone ${hotelPhoneNumber}`,
      );
    }
    if (!hotel.business_id) {
      throw new CloudbedsConfigurationError(
        `CloudbedsReservationService.${logContext}: Hotel ${hotel.id} is missing business_id`,
      );
    }

    const hotelConfig =
      await hotelConfigurationService.getHotelConfigurationByHotelId(hotel.id);
    const dateResult = validateAndCorrectDates(
      availabilityParams.start_date,
      availabilityParams.end_date,
      hotel.timezone,
      hotelConfig,
    );
    const correctedParams = {
      ...singleRoomParams,
      start_date: dateResult.start_date,
      end_date: dateResult.end_date,
    };
    const dateCorrectionDetails = dateResult.dateCorrectionDetails;

    const availabilityResponse = await fetchQuote(
      correctedParams,
      phoneNumber,
      hotelPhoneNumber,
    );

    const { start_date, end_date } = correctedParams;
    const nights = Math.max(1, dayjs(end_date).diff(dayjs(start_date), 'day'));
    const isNoPayment =
      hotel.payment_provider === PaymentProvider.NOT_APPLICABLE;

    if (availabilityResponse.groups.length === 0) {
      return {
        groups: [],
        discount: null,
        message: `No rooms are available with check-in on ${liteStayDate(start_date)} and check-out on ${liteStayDate(end_date)} for the requested dates and occupancy. Please try different dates or occupancy.`,
        ...(dateCorrectionDetails && {
          date_correction_details: dateCorrectionDetails,
        }),
      };
    }

    const roomsInfo = await this.getRoomsInfo(hotel.business_id);
    const roomMetaMap = new Map(roomsInfo.rooms.map((r) => [r.room_id, r]));
    const fridayNight = liteFridayNight(start_date, end_date);

    const groups = availabilityResponse.groups.map((group) => {
      const { base_rate, taxes, total_amount, amountCharged, currency, fees } =
        group.pricing;
      const effectiveDeposit = isNoPayment ? 0 : amountCharged;
      const meta = roomMetaMap.get(group.room_id);
      const maxOccupancyText = meta?.max_occupancy
        ? ` The maximum occupancy of the room is ${meta.max_occupancy === 1 ? '1 person' : `${meta.max_occupancy} people`}.`
        : '';

      let description = `For room ${group.room_name} (room_id: ${group.room_id}), ${group.available_units} unit${group.available_units === 1 ? ' is' : 's are'} available, with check-in on ${liteStayDate(start_date)} and check-out on ${liteStayDate(end_date)}`;
      if (group.rate_plan_options) {
        description += `, for ${nights} night${nights > 1 ? 's' : ''} (prices shown are for one adult)${liteRatePlanOptionsText(currency, group.rate_plan_options, group.rate_plan?.standard_total, isNoPayment)}${fridayNight}`;
      } else {
        description += `, the base rate is ${formatCurrencyAmount(currency, base_rate)} for ${nights} night${nights > 1 ? 's' : ''} (prices shown are for one adult), taxes of ${formatCurrencyAmount(currency, taxes)}, fees of ${formatCurrencyAmount(currency, fees)}, and a total of ${formatCurrencyAmount(currency, total_amount)}.`;
        description += liteRatePlanText(currency, group.rate_plan);
        description += liteNightlyRates(currency, group.pricing.stay_dates);
        description += fridayNight;
        if (!isNoPayment) {
          description += ` The initial deposit to secure the reservation is ${formatCurrencyAmount(currency, effectiveDeposit)}.`;
        } else {
          description += ` No payment is required to secure this reservation.`;
        }
      }
      description += maxOccupancyText;
      description += ` You cannot book beyond the ${group.available_units} available unit${group.available_units === 1 ? '' : 's'}.`;
      if ((availabilityParams.num_pets ?? 0) > 0) {
        // applyPetFee adds the pet fee to fees and the total, never to base rates or stay_dates.
        description += ` The fees and total include the pet fees; base rates, including each night's, don't.`;
      }
      return { [group.room_name]: description };
    });

    return {
      groups,
      discount: null,
      ...(dateCorrectionDetails && {
        date_correction_details: dateCorrectionDetails,
      }),
    };
  }

  /**
   * Web V2 availability is not used for Cloudbeds hotels in the initial
   * rollout — voice/SMS flows use the single-room methods above. Calling
   * this surfaces the gap explicitly rather than silently returning.
   */
  async getAllRatesForRoomType(): Promise<never> {
    throw new BadRequestError(
      'CloudbedsReservationService: getAllRatesForRoomType is not yet supported for Cloudbeds',
    );
  }

  async getWebRoomAvailabilityV2(): Promise<never> {
    throw new BadRequestError(
      'CloudbedsReservationService: web V2 availability is not yet supported for Cloudbeds',
    );
  }

  // ========== QUOTE ==========

  async getQuote(params: PMSQuoteRequest): Promise<PMSQuote> {
    const {
      business_id,
      room_id,
      check_in,
      check_out,
      num_adults,
      num_children = 0,
      num_pets = 0,
      hotel_id,
    } = params;

    const hotel = await hotelService.getHotelById(hotel_id);
    if (!hotel) {
      throw new NoDataError(
        `CloudbedsReservationService.getQuote: Hotel not found for hotel_id ${hotel_id}`,
      );
    }
    const currency = hotel.currency;
    const credentials = await resolveCloudbedsCredentials(hotel);
    const { propertyID, apiToken, hotelId } = credentials;
    if (propertyID !== String(business_id)) {
      logger.warn(
        'CloudbedsReservationService.getQuote: business_id mismatch against hotels.business_id',
        {
          request_business_id: business_id,
          hotel_property_id: propertyID,
        },
      );
    }

    const roomTypeID = String(room_id);

    // Read before the rate: it decides whether the price comes from getRate
    // or from the hotel's public rate plans.
    const hotelConfig =
      await hotelConfigurationService.getHotelConfigurationByHotelId(hotel_id);
    const publicRatePlans = publicRatePlanSettings(
      hotelConfig?.rate_code_config,
    );

    const [{ rate, ratePlan, fullDeposit }, rateTaxes, petFeeItem] =
      await Promise.all([
        publicRatePlans
          ? this.quotePublicRatePlan({
              propertyID,
              roomTypeID,
              stay: { startDate: check_in, endDate: check_out },
              adults: num_adults,
              children: num_children,
              preferredRatePlanName: params.rate_code,
              promoCode: this.resolvePromoCode(
                publicRatePlans,
                params.promo_code,
                hotelId,
                'getQuote',
              ),
              settings: publicRatePlans,
              ctx: { apiToken, hotelId },
            })
          : this.client
              .getRate(
                validateGetRateQuery({
                  propertyID,
                  roomTypeID,
                  startDate: check_in,
                  endDate: check_out,
                  adults: num_adults,
                  children: num_children,
                  detailedRates: true,
                }),
                { apiToken, hotelId },
              )
              .then((rate) => ({ rate, ratePlan: null, fullDeposit: false })),
        this.fetchTaxesAndFees(
          propertyID,
          apiToken,
          hotelId,
          hotelConfig?.rate_code_config?.exclude_tax_fee_ids,
          hotelConfig?.rate_code_config?.include_tax_fee_ids,
        ),
        num_pets > 0
          ? this.fetchPetFeeItem(
              propertyID,
              apiToken,
              hotelId,
              hotelConfig?.pet_fee_configuration?.cloudbeds_item_id,
            )
          : Promise.resolve(null),
      ]);

    if (!rate) {
      throw new CloudbedsRoomUnavailableError(
        `CloudbedsReservationService.getQuote: No rate returned for room_id ${room_id}`,
      );
    }

    const pricingInput: CloudbedsPricingInput = {
      rate,
      taxesAndFees: rateTaxes,
      currency,
      checkIn: check_in,
      checkOut: check_out,
      numAdults: num_adults,
      numChildren: num_children,
      numPets: num_pets,
      petFeeAddon: petFeeItem,
      roomTypeID,
      hotelId,
      hotelConfig,
      paymentProvider: hotel.payment_provider,
      fullDeposit,
    };
    const pricing = this.computePricing(pricingInput);

    const quote: PMSQuote = {
      base_rate: pricing.base_rate,
      taxes: pricing.taxes,
      fees: pricing.fees,
      total_amount: pricing.total_amount,
      amountCharged: pricing.amountCharged,
      currency: pricing.currency,
      raw_response: rate,
      room_type_id: room_id,
      pricing,
      ...(ratePlan && {
        rate_id: ratePlan.rate_id,
        rate_code: ratePlan.rate_code,
        standard_total: ratePlan.standard_total,
        ...(ratePlan.promo_code && { promo_code: ratePlan.promo_code }),
        // What Cloudbeds' postReservation grandTotal should come to: the pet
        // fee is posted to the reservation afterwards, as an item.
        total_before_pet_fee:
          num_pets > 0
            ? this.computePricing({ ...pricingInput, numPets: 0 }).total_amount
            : pricing.total_amount,
      }),
    };

    return quote;
  }

  /**
   * getQuote's rate for `rate_code_config.public_rate_plans`: the
   * plan {@link selectPublicRatePlan} picks for the room type and stay now
   * (`preferredRatePlanName`, the request's `rate_code`, when it is still one
   * of the bookable public plans), with the plans of `promoCode` (an allowed
   * code) competing on price.
   *
   * With `quote_all_rate_plans` the guest chooses: `preferredRatePlanName` is
   * required and must still be one of the listed plans; the booking is
   * refused rather than put on another plan.
   */
  private async quotePublicRatePlan({
    propertyID,
    roomTypeID,
    stay,
    adults,
    children,
    preferredRatePlanName,
    promoCode,
    settings,
    ctx,
  }: {
    propertyID: string;
    roomTypeID: string;
    stay: CloudbedsStay;
    adults: number;
    children: number;
    preferredRatePlanName: string | undefined;
    promoCode: string | null;
    settings: PublicRatePlanSettings;
    ctx: { apiToken: string; hotelId: string };
  }): Promise<{
    rate: CloudbedsRate;
    ratePlan: CloudbedsQuotedRatePlan;
    fullDeposit: boolean;
  }> {
    const rows = await this.fetchRatePlanRows(
      {
        propertyIDs: propertyID,
        startDate: stay.startDate,
        endDate: stay.endDate,
        adults,
        children,
      },
      ctx,
      promoCode,
    );
    const typeRows = rows.filter((row) => row.roomTypeID === roomTypeID);
    const selection = settings.quoteAllRatePlans
      ? this.chosenRatePlan(typeRows, stay, settings, preferredRatePlanName)
      : selectPublicRatePlan(typeRows, stay, {
          ...settings,
          preferredRatePlanName,
        });
    if (!selection) {
      throw new CloudbedsRoomUnavailableError(
        `CloudbedsReservationService.getQuote: No public rate plan can be booked for room_id ${roomTypeID} from ${stay.startDate} to ${stay.endDate}`,
      );
    }
    return {
      rate: toCloudbedsRate(selection),
      ratePlan: this.toQuotedRatePlan(selection, promoCode, settings),
      fullDeposit: isFullDepositRatePlan(
        settings.fullDepositRatePlans,
        selection.row.ratePlanNamePublic,
      ),
    };
  }

  /**
   * `quote_all_rate_plans`: the plan the guest named, if it can still be
   * booked for the room type and stay. Null when no plan can be booked; a
   * missing or no longer offered name is refused, naming the plans offered.
   */
  private chosenRatePlan(
    rows: CloudbedsRoomTypeRatePlan[],
    stay: CloudbedsStay,
    settings: PublicRatePlanSettings,
    ratePlanName: string | undefined,
  ): CloudbedsRatePlanSelection | null {
    const listed = listPublicRatePlans(rows, stay, settings);
    if (listed.length === 0) return null;
    const offered = listed
      .map((plan) => `'${ratePlanDisplayName(plan.row.ratePlanNamePublic)}'`)
      .join(', ');
    const name = ratePlanName?.trim();
    if (!name) {
      throw new BadRequestError(
        `This hotel offers more than one rate, so nothing was booked. Ask the guest which rate they want and send its name as rate_code. Rates offered for this room and these dates: ${offered}.`,
      );
    }
    const chosen = findNamedRatePlan(listed, name);
    if (!chosen) {
      throw new BadRequestError(
        `The '${name}' rate can't be booked for this room on these dates, so nothing was booked. Rates offered for this room and these dates: ${offered}.`,
      );
    }
    return chosen;
  }

  async getQuoteForModification(
    existingReservation: ReservationDTO,
    newCheckIn: string,
    newCheckOut: string,
    _discount: unknown,
  ): Promise<PMSQuote> {
    const hotelId =
      existingReservation.hotel?.id ?? existingReservation.hotel_id;
    if (!hotelId) {
      throw new NoDataError(
        'CloudbedsReservationService.getQuoteForModification: hotel_id is required',
      );
    }

    const hotel = await hotelService.getHotelById(hotelId);
    if (!hotel) {
      throw new NoDataError(
        `CloudbedsReservationService.getQuoteForModification: Hotel not found for hotel_id ${hotelId}`,
      );
    }

    const currency = hotel.currency;
    const credentials = await resolveCloudbedsCredentials(hotel);
    const { propertyID, apiToken, hotelId: credHotelId } = credentials;

    const roomTypeID = String(existingReservation.room_id);
    const numAdults = existingReservation.num_adults;
    const numChildren = existingReservation.num_children ?? 0;
    const numPets = existingReservation.num_pets ?? 0;

    // When the room type differs from the stored quote, existing per-night
    // pricing was for the old room and cannot be reused.
    const storedRoomTypeId =
      existingReservation.quote?.quote_object?.room_type_id;
    const roomChanged =
      storedRoomTypeId != null &&
      existingReservation.room_id !== storedRoomTypeId;

    // Build per-night map from the stored raw_response
    const existingDetailed: CloudbedsRateDetailed[] =
      existingReservation.quote?.quote_object?.raw_response?.roomRateDetailed ??
      [];
    const existingPricingMap = new Map<string, CloudbedsRateDetailed>();
    if (!roomChanged) {
      for (const entry of existingDetailed) {
        existingPricingMap.set(entry.date, entry);
      }
    }

    // Partition new date range into retained (reuse) vs new (fetch)
    const retainedEntries: CloudbedsRateDetailed[] = [];
    const newDateStrings: string[] = [];
    let cursor = dayjs(newCheckIn);
    const checkOutDay = dayjs(newCheckOut);
    while (cursor.isBefore(checkOutDay)) {
      const dateStr = cursor.format('YYYY-MM-DD');
      const existing = existingPricingMap.get(dateStr);
      if (existing) {
        retainedEntries.push(existing);
      } else {
        newDateStrings.push(dateStr);
      }
      cursor = cursor.add(1, 'day');
    }

    // Fetch rates only for new dates, grouped into contiguous ranges
    const freshEntries: CloudbedsRateDetailed[] = [];
    if (newDateStrings.length > 0) {
      const contiguousRanges = groupContiguousDates(newDateStrings);
      const rangeResults = await Promise.all(
        contiguousRanges.map(async (range) => {
          const startDate = range[0];
          const endDate = dayjs(range[range.length - 1])
            .add(1, 'day')
            .format('YYYY-MM-DD');
          const rateResponse = await this.client.getRate(
            validateGetRateQuery({
              propertyID,
              roomTypeID,
              startDate,
              endDate,
              adults: numAdults,
              children: numChildren,
              detailedRates: true,
            }),
            { apiToken, hotelId: credHotelId },
          );
          return rateResponse?.roomRateDetailed ?? [];
        }),
      );
      for (const entries of rangeResults) {
        freshEntries.push(...entries);
      }
    }

    const mergedDetailed = [...retainedEntries, ...freshEntries].sort((a, b) =>
      a.date.localeCompare(b.date),
    );

    if (mergedDetailed.length === 0) {
      throw new CloudbedsRoomUnavailableError(
        'CloudbedsReservationService.getQuoteForModification: No rate data available for the requested dates',
      );
    }

    // Build synthetic CloudbedsRate from merged per-night data
    const syntheticRate: CloudbedsRate = {
      rateID:
        existingReservation.quote?.quote_object?.raw_response?.rateID ?? '',
      isDerived: false,
      roomRate: mergedDetailed.reduce((s, e) => s + Number(e.rate ?? 0), 0),
      totalRate: mergedDetailed.reduce(
        (s, e) => s + Number(e.totalRate ?? 0),
        0,
      ),
      roomsAvailable: 1,
      daysOfWeek: null,
      roomRateDetailed: mergedDetailed,
    };

    logger.info(
      'CloudbedsReservationService.getQuoteForModification: Modification quote built',
      {
        retained_dates: retainedEntries.length,
        fresh_dates: freshEntries.length,
        room_changed: roomChanged,
      },
    );

    const hotelConfig =
      await hotelConfigurationService.getHotelConfigurationByHotelId(hotelId);
    const [rateTaxes, petFeeItem] = await Promise.all([
      this.fetchTaxesAndFees(
        propertyID,
        apiToken,
        credHotelId,
        hotelConfig?.rate_code_config?.exclude_tax_fee_ids,
        hotelConfig?.rate_code_config?.include_tax_fee_ids,
      ),
      numPets > 0
        ? this.fetchPetFeeItem(
            propertyID,
            apiToken,
            credHotelId,
            hotelConfig?.pet_fee_configuration?.cloudbeds_item_id,
          )
        : Promise.resolve(null),
    ]);

    const pricing = this.computePricing({
      rate: syntheticRate,
      taxesAndFees: rateTaxes,
      currency,
      checkIn: newCheckIn,
      checkOut: newCheckOut,
      numAdults,
      numChildren,
      numPets,
      petFeeAddon: petFeeItem,
      roomTypeID,
      hotelId: credHotelId,
      hotelConfig,
      paymentProvider: hotel.payment_provider,
      // Guests can't change a full_deposit booking (nonRefundableRatePlanGuard);
      // any other caller still keeps its full-charge basis.
      fullDeposit: isFullDepositRatePlan(
        hotelConfig?.rate_code_config?.full_deposit,
        existingReservation.rate_code,
      ),
    });

    const quote: PMSQuote = {
      base_rate: pricing.base_rate,
      taxes: pricing.taxes,
      fees: pricing.fees,
      total_amount: pricing.total_amount,
      amountCharged: pricing.amountCharged,
      currency: pricing.currency,
      raw_response: syntheticRate,
      room_type_id: existingReservation.room_id,
      pricing,
    };

    return quote;
  }

  // ========== RESERVATION LIFECYCLE ==========

  async createReservation(
    params: CreateReservationParams,
  ): Promise<CreateReservationResponse> {
    validateCreateReservationParams(params);
    const { reservation, customer, quote } = params;

    const credentials = await resolveCloudbedsCredentials(reservation.hotel_id);
    const { propertyID, apiToken, hotelId } = credentials;

    const hotelConfig =
      await hotelConfigurationService.getHotelConfigurationByHotelId(hotelId);
    const sourceId = hotelConfig?.dextr_pms_source_id;

    const roomTypeID = String(reservation.room_id);
    if (!roomTypeID || !/^\d+$/.test(roomTypeID)) {
      throw new BadRequestError(
        `CloudbedsReservationService.createReservation: invalid room_id ${reservation.room_id}`,
      );
    }

    const startDate = dayjs(reservation.check_in).format('YYYY-MM-DD');
    const endDate = dayjs(reservation.check_out).format('YYYY-MM-DD');

    const publicRatePlans = publicRatePlanSettings(
      hotelConfig?.rate_code_config,
    );
    const [ratePlan] = publicRatePlans
      ? await this.confirmQuotedRatePlans(
          [{ reservation, quote: quote?.quote_object }],
          { startDate, endDate },
          publicRatePlans,
          { propertyID, apiToken, hotelId },
          'CloudbedsReservationService.createReservation',
        )
      : [undefined];

    const requestedRoomID = reservation.requested_room_id ?? undefined;
    const payload = this.buildPostReservationPayload(
      params,
      propertyID,
      roomTypeID,
      sourceId,
      ratePlan,
      requestedRoomID,
    );

    const response = requestedRoomID
      ? await postReservationWithRequestedRoom(
          this.client,
          {
            withRoom: payload,
            withoutRoom: this.buildPostReservationPayload(
              params,
              propertyID,
              roomTypeID,
              sourceId,
              ratePlan,
            ),
          },
          { apiToken, hotelId, bookingId: reservation.booking_id },
        )
      : await this.client.postReservation(payload, { apiToken, hotelId });

    logger.info(
      'CloudbedsReservationService.createReservation: reservation created',
      {
        booking_id: reservation.booking_id,
        cloudbeds_reservation_id: response.reservationID,
        quote_total: quote?.total_amount,
        ...(ratePlan && {
          room_rate_id: ratePlan.roomRateID,
          promo_code: ratePlan.promoCode,
        }),
      },
    );

    if (ratePlan) {
      this.checkBookedTotalMatchesQuote(
        response,
        [{ quote: quote?.quote_object, numPets: reservation.num_pets ?? 0 }],
        hotelId,
        'CloudbedsReservationService.createReservation',
      );
    }

    logKpi({
      stat: KpiStat.CloudbedsReservationCreated,
      value: 1,
      contextName: 'cloudbedsReservationService',
      clientId: hotelId,
      contextId: response.reservationID,
    });

    const numPets = reservation.num_pets ?? 0;
    if (numPets > 0) {
      await this.linkPetFeeToReservation({
        propertyID,
        reservationID: response.reservationID,
        numPets,
        checkIn: startDate,
        checkOut: endDate,
        roomTypeID,
        quote,
        apiToken,
        hotelId,
        bookingId: reservation.booking_id,
      });
    }

    if (requestedRoomID && reservation.requested_room_name) {
      await settleRequestedRoom(
        this.client,
        { propertyID, apiToken, hotelId },
        {
          reservationID: response.reservationID,
          roomTypeID,
          roomID: requestedRoomID,
          roomName: reservation.requested_room_name,
          bookingId: reservation.booking_id,
        },
      );
    }

    return {
      reservation_id: response.reservationID,
    };
  }

  /** {@link checkRequestedRoom} with this hotel's Cloudbeds credentials. */
  async checkRequestedRoom(
    hotelId: string,
    request: {
      roomTypeID: string;
      startDate: string;
      endDate: string;
      roomNumber: string;
    },
  ): Promise<CloudbedsRequestedRoomCheck> {
    const { propertyID, apiToken } = await resolveCloudbedsCredentials(hotelId);
    return checkRequestedRoom(
      this.client,
      { propertyID, apiToken, hotelId },
      request,
    );
  }

  /**
   * processCloudbedsSubReservation step 2.
   *
   * Books every room of one Dextr booking as ONE Cloudbeds reservation. Each
   * room becomes a subReservationID (first room = the reservationID, others
   * "<reservationID>-N"; Cloudbeds does not number them in order), so the
   * guest's card only has to be attached once, to the main
   * reservationID. Called from finalizePmsReservations only when the
   * processCloudbedsSubReservation flow asks for it.
   *
   * Flow:
   *   2a. validate every room and require one shared stay (a Cloudbeds
   *       reservation has a single startDate/endDate)
   *   2b. rooms of one type with the same guests share one rooms/adults/children
   *       entry with quantity = number of rooms (Cloudbeds books them
   *       unassigned, whatever the property's MyBookings settings). Only a
   *       room type whose rooms have different guest counts needs one entry
   *       per room, each on a free physical roomID from getRooms: Cloudbeds
   *       merges entries of the same room type and reads adults/children per
   *       room type, and honours roomID only when room assignment is enabled
   *       in MyBookings.
   *   2c. build the first room's payload with buildPostReservationPayload,
   *       then the rooms/adults/children entries from 2b
   *   2d. one postReservation call (atomic: all rooms or none)
   *   2e. match each subReservationID to its Dextr room (by roomID, then room
   *       type); every room must get one, because each Dextr row stores its
   *       own subReservationID as external_id (unique per hotel). Any failure
   *       here (fewer rooms than sent, getReservation error) cancels the
   *       reservation and fails.
   *   2f. post pet fees per room on the shared reservation
   */
  async createReservationsForBooking(
    reservations: ReservationDTO[],
    logPrefix = 'processCloudbedsSubReservation.createReservationsForBooking',
  ): Promise<{
    reservation_id: string;
    sub_reservations: {
      booking_id: string;
      sub_reservation_id: string;
    }[];
  }> {
    // 2a. Validate every room and require one shared stay.
    const paramsList: CreateReservationParams[] = reservations.map((r) => ({
      reservation: r,
      customer: r.customer,
      quote: r.quote!,
      discount: r.discount,
      notes_from_partner: r.notes_from_partner,
    }));
    paramsList.forEach((params) => validateCreateReservationParams(params));

    const first = reservations[0];
    const startDate = dayjs(first.check_in).format('YYYY-MM-DD');
    const endDate = dayjs(first.check_out).format('YYYY-MM-DD');
    const mixedDates = reservations.some(
      (r) =>
        dayjs(r.check_in).format('YYYY-MM-DD') !== startDate ||
        dayjs(r.check_out).format('YYYY-MM-DD') !== endDate,
    );
    if (mixedDates) {
      throw new BadRequestError(
        `${logPrefix}: rooms of booking ${first.booking_id} have different stay dates; one Cloudbeds reservation needs one stay`,
      );
    }

    const roomTypeIDs = reservations.map((r) => String(r.room_id));
    const invalidRoomTypeID = roomTypeIDs.find((id) => !/^\d+$/.test(id));
    if (invalidRoomTypeID !== undefined) {
      throw new BadRequestError(
        `${logPrefix}: invalid room_id ${invalidRoomTypeID}`,
      );
    }

    const credentials = await resolveCloudbedsCredentials(first.hotel_id);
    const { propertyID, apiToken, hotelId } = credentials;
    const hotelConfig =
      await hotelConfigurationService.getHotelConfigurationByHotelId(hotelId);
    const sourceId = hotelConfig?.dextr_pms_source_id;

    const publicRatePlans = publicRatePlanSettings(
      hotelConfig?.rate_code_config,
    );
    const ratePlans = publicRatePlans
      ? await this.confirmQuotedRatePlans(
          reservations.map((r) => ({
            reservation: r,
            quote: r.quote?.quote_object,
          })),
          { startDate, endDate },
          publicRatePlans,
          { propertyID, apiToken, hotelId },
          `${logPrefix}.confirmQuotedRatePlans`,
        )
      : reservations.map((): CloudbedsRatePlanBooking | undefined => undefined);
    const roomRateIDs = ratePlans.map((plan) => plan?.roomRateID);
    // One Cloudbeds reservation carries one promoCode, so it is sent only when
    // every room is on that code's plan; the roomRateIDs set the prices.
    const promoCodes = new Set(ratePlans.map((plan) => plan?.promoCode));
    const bookingPromoCode =
      promoCodes.size === 1 ? [...promoCodes][0] : undefined;

    // 2b. Cloudbeds merges rooms[] entries that share a roomTypeID (dev test
    // BK37547 booked 1 of 3) and reads adults/children per room type. Rooms
    // of one type with the same guests (and rate plan) therefore go in one
    // entry with quantity = number of rooms, which needs no MyBookings room
    // assignment. Only a type whose rooms have different guests or rate plans
    // gets one entry per room on its own free physical roomID.
    const entryKey = (r: ReservationDTO, i: number) =>
      `${r.num_adults}:${r.num_children ?? 0}:${roomRateIDs[i] ?? ''}`;
    const typesNeedingRoomID = new Set(
      [...new Set(roomTypeIDs)].filter(
        (type) =>
          new Set(
            reservations.flatMap((r, i) =>
              roomTypeIDs[i] === type ? [entryKey(r, i)] : [],
            ),
          ).size > 1,
      ),
    );
    const roomIDs =
      typesNeedingRoomID.size > 0
        ? await this.pickFreeRoomIds(
            reservations,
            roomTypeIDs,
            typesNeedingRoomID,
            { propertyID, startDate, endDate },
            { apiToken, hotelId },
            `${logPrefix}.pickFreeRoomIds`,
          )
        : reservations.map((): string | undefined => undefined);

    const entries: {
      roomTypeID: string;
      rooms: number;
      adults: number;
      children: number;
      roomID?: string;
      roomRateID?: string;
    }[] = [];
    const sharedEntryByType = new Map<string, (typeof entries)[number]>();
    reservations.forEach((r, i) => {
      const roomID = roomIDs[i];
      const roomRateID = roomRateIDs[i];
      const shared = roomID ? undefined : sharedEntryByType.get(roomTypeIDs[i]);
      if (shared) {
        shared.rooms += 1;
        return;
      }
      const entry = {
        roomTypeID: roomTypeIDs[i],
        rooms: 1,
        adults: r.num_adults,
        children: r.num_children ?? 0,
        ...(roomID && { roomID }),
        ...(roomRateID && { roomRateID }),
      };
      entries.push(entry);
      if (!roomID) sharedEntryByType.set(roomTypeIDs[i], entry);
    });

    // 2c. First room's payload, then the indexed rooms[i] / adults[i] /
    // children[i] entries (Cloudbeds Reservation FAQ).
    const payload: CloudbedsPostReservationRequest = {
      ...this.buildPostReservationPayload(
        paramsList[0],
        propertyID,
        roomTypeIDs[0],
        sourceId,
      ),
      // One Cloudbeds reservation for the whole booking, so it carries the
      // parent booking id (BK123), not the first room's (BK123_1).
      thirdPartyIdentifier: first.booking_id.split('_')[0],
      ...(bookingPromoCode && { promoCode: bookingPromoCode }),
      rooms: entries.map((e) => ({
        roomTypeID: e.roomTypeID,
        quantity: e.rooms,
        ...(e.roomID && { roomID: e.roomID }),
        ...(e.roomRateID && { roomRateID: e.roomRateID }),
      })),
      adults: entries.map((e) => ({
        roomTypeID: e.roomTypeID,
        quantity: e.adults,
        ...(e.roomID && { roomID: e.roomID }),
      })),
      children: entries.map((e) => ({
        roomTypeID: e.roomTypeID,
        quantity: e.children,
        ...(e.roomID && { roomID: e.roomID }),
      })),
    };

    logger.info(`${logPrefix}: posting one reservation for all rooms`, {
      booking_ids: reservations.map((r) => r.booking_id),
      thirdPartyIdentifier: payload.thirdPartyIdentifier,
      promoCode: payload.promoCode,
      rooms: payload.rooms,
      adults: payload.adults,
      children: payload.children,
    });

    // 2d. One postReservation call for every room.
    const response = await this.client.postReservation(payload, {
      apiToken,
      hotelId,
    });

    // From here Cloudbeds already holds the reservation. Any failure while
    // matching rooms (including the getReservation fallback) cancels it before
    // rethrowing, so a retry doesn't double-book or find the rooms taken.
    let matched: { booking_id: string; sub_reservation_id: string }[];
    try {
      // 2e. Match each subReservationID to its Dextr room. Rooms booked by
      // roomID may come back as assigned rather than in `unassigned`, so when
      // the response lists fewer rooms than sent, read them from getReservation.
      let candidates: {
        subReservationID?: string;
        roomTypeID?: string;
        roomID?: string;
        adults?: number | string;
        children?: number | string;
        roomTotal?: number;
      }[] = [...(response.unassigned ?? [])];
      if (candidates.length < reservations.length) {
        logger.info(
          `${logPrefix}.getReservation: response listed ${candidates.length} of ${reservations.length} rooms; reading the reservation`,
          { cloudbeds_reservation_id: response.reservationID },
        );
        const full = await this.client.getReservation(
          { propertyID, reservationID: response.reservationID },
          { apiToken, hotelId },
        );
        const seen = new Set<string>();
        candidates = [...(full.assigned ?? []), ...(full.unassigned ?? [])]
          .filter((room) => {
            // A split room repeats its subReservationID; keep it once.
            const key = room.subReservationID ?? '';
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
          })
          .map((room) => ({
            subReservationID: room.subReservationID,
            roomTypeID: room.roomTypeID,
            roomID: room.roomID,
            adults: room.adults,
            children: room.children,
          }));
      }
      const unmatched = [...candidates];
      const subReservations = reservations.map((r, i) => {
        // Prefer the exact room we asked for; fall back to the room type.
        let index = unmatched.findIndex(
          (room) => room.roomID && String(room.roomID) === roomIDs[i],
        );
        if (index < 0) {
          index = unmatched.findIndex(
            (room) => String(room.roomTypeID) === roomTypeIDs[i],
          );
        }
        const match = index >= 0 ? unmatched.splice(index, 1)[0] : undefined;
        return {
          booking_id: r.booking_id,
          sub_reservation_id: match?.subReservationID ?? null,
          room_type_id: roomTypeIDs[i],
          room_id_sent: roomIDs[i],
          room_id_cloudbeds: match?.roomID,
          adults_sent: r.num_adults,
          adults_cloudbeds: match?.adults,
          children_sent: r.num_children ?? 0,
          children_cloudbeds: match?.children,
          dextr_room_total: r.quote?.total_amount,
          cloudbeds_room_total: match?.roomTotal,
        };
      });

      const dextrTotal = reservations.reduce(
        (sum, r) => sum + (r.quote?.total_amount ?? 0),
        0,
      );
      logger.info(`${logPrefix}: reservation created`, {
        cloudbeds_reservation_id: response.reservationID,
        cloudbeds_status: response.status,
        cloudbeds_grand_total: response.grandTotal,
        dextr_total: dextrTotal,
        sub_reservations: subReservations,
        unmatched_cloudbeds_rooms: unmatched,
      });
      // Every Dextr room needs its own subReservationID. If Cloudbeds created
      // fewer rooms than we sent, fail; the catch below cancels the
      // reservation so the guest isn't left with a partial booking.
      if (subReservations.some((sub) => !sub.sub_reservation_id)) {
        logger.error(
          `${logPrefix}: could not match every room to a subReservationID`,
          {
            cloudbeds_reservation_id: response.reservationID,
            sub_reservations: subReservations,
          },
        );
        throw new BaseError(
          `${logPrefix}: Cloudbeds created ${candidates.length} of ${reservations.length} rooms for booking ${first.booking_id}`,
        );
      }
      matched = subReservations.map(({ booking_id, sub_reservation_id }) => ({
        booking_id,
        sub_reservation_id: sub_reservation_id!,
      }));
    } catch (error) {
      logger.error(
        `${logPrefix}: matching rooms failed; cancelling Cloudbeds reservation ${response.reservationID}`,
        error,
      );
      await this.client
        .putReservation(
          {
            propertyID,
            reservationID: response.reservationID,
            status: 'canceled',
            reason: 'Not every room could be matched',
          },
          { apiToken, hotelId },
        )
        .catch((cancelError) =>
          // Logged, not thrown: the matching error is the one to report.
          logger.error(
            `${logPrefix}: CRITICAL - could not cancel Cloudbeds reservation ${response.reservationID}`,
            cancelError,
          ),
        );
      throw error;
    }

    if (roomRateIDs.some(Boolean)) {
      this.checkBookedTotalMatchesQuote(
        response,
        reservations.map((r) => ({
          quote: r.quote?.quote_object,
          numPets: r.num_pets ?? 0,
        })),
        hotelId,
        'CloudbedsReservationService.createReservationsForBooking',
        logPrefix,
      );
    }

    logKpi({
      stat: KpiStat.CloudbedsReservationCreated,
      value: reservations.length,
      contextName: 'cloudbedsReservationService',
      clientId: hotelId,
      contextId: response.reservationID,
    });

    // 2f. Pet fees per room, all on the shared reservation.
    for (const r of reservations) {
      const numPets = r.num_pets ?? 0;
      if (numPets <= 0) continue;
      logger.info(
        `${logPrefix}.linkPetFeeToReservation: posting pet fee for ${r.booking_id}`,
        { cloudbeds_reservation_id: response.reservationID, numPets },
      );
      await this.linkPetFeeToReservation({
        propertyID,
        reservationID: response.reservationID,
        numPets,
        checkIn: startDate,
        checkOut: endDate,
        roomTypeID: String(r.room_id),
        quote: r.quote!,
        apiToken,
        hotelId,
        bookingId: r.booking_id,
      });
    }

    return {
      reservation_id: response.reservationID,
      sub_reservations: matched,
    };
  }

  /**
   * With `rate_code_config.public_rate_plans`: the plan to book each
   * room on, which is its quote's `rate_id` (and `promo_code`, for a promo
   * plan) once `getAvailableRoomTypes` (sent the same promo code) shows
   * Cloudbeds still sells that plan for the room type and the whole stay at
   * the quoted room rate. Cloudbeds books any `roomRateID` it is sent, even
   * outside the plan's own restrictions (a 2-night-minimum plan for 1 night),
   * so a plan it no longer offers is never sent, and the base plan is never
   * booked in place of the quoted one: the booking is refused, before
   * anything is created, so the guest gets a new price. So is a promo plan
   * whose code the hotel no longer allows. A room quoted without a plan
   * (before the hotel opted in) books as before, with no `roomRateID`. A
   * Cloudbeds error here fails the booking too.
   */
  private async confirmQuotedRatePlans(
    rooms: { reservation: ReservationDTO; quote: PMSQuote | undefined }[],
    stay: CloudbedsStay,
    settings: PublicRatePlanSettings,
    ctx: { propertyID: string; apiToken: string; hotelId: string },
    logPrefix: string,
  ): Promise<(CloudbedsRatePlanBooking | undefined)[]> {
    const quotedPlans = rooms.map(
      ({ quote }): CloudbedsRatePlanBooking | undefined =>
        quote?.rate_id == null || quote.rate_id === ''
          ? undefined
          : {
              roomRateID: String(quote.rate_id),
              ...(quote.promo_code && { promoCode: String(quote.promo_code) }),
            },
    );
    // A code the hotel no longer allows is never sent to Cloudbeds again.
    const promoCodeAllowed = (plan: CloudbedsRatePlanBooking) =>
      !plan.promoCode || allowedPromoCode(settings, plan.promoCode) !== null;
    const searchKey = (
      reservation: ReservationDTO,
      plan: CloudbedsRatePlanBooking,
    ) =>
      `${reservation.num_adults}:${reservation.num_children ?? 0}:${plan.promoCode ?? ''}`;
    const searches = new Map<
      string,
      { adults: number; children: number; promoCode?: string }
    >(
      rooms.flatMap(({ reservation }, i) => {
        const plan = quotedPlans[i];
        if (!plan || !promoCodeAllowed(plan)) return [];
        return [
          [
            searchKey(reservation, plan),
            {
              adults: reservation.num_adults,
              children: reservation.num_children ?? 0,
              promoCode: plan.promoCode,
            },
          ] as const,
        ];
      }),
    );
    if (quotedPlans.every((plan) => !plan)) {
      logger.info(
        `${logPrefix}: no room was quoted on a rate plan; booking the base plan`,
        { booking_ids: rooms.map(({ reservation }) => reservation.booking_id) },
      );
      return quotedPlans;
    }

    const rowsBySearch = new Map(
      await Promise.all(
        [...searches.entries()].map(
          async ([key, { adults, children, promoCode }]) => {
            const query = validateGetAvailableRoomTypesQuery({
              propertyIDs: ctx.propertyID,
              startDate: stay.startDate,
              endDate: stay.endDate,
              adults,
              children,
            });
            const searchCtx = { apiToken: ctx.apiToken, hotelId: ctx.hotelId };
            const rows = promoCode
              ? await this.promoCodeRows(query, searchCtx, promoCode)
              : await this.client.getAvailableRoomTypesWithRatePlans(
                  query,
                  searchCtx,
                );
            return [key, rows] as const;
          },
        ),
      ),
    );

    const refused = rooms.flatMap(({ reservation, quote }, i) => {
      const plan = quotedPlans[i];
      if (!plan) return [];
      const offer = promoCodeAllowed(plan)
        ? findOfferedRatePlan(
            (rowsBySearch.get(searchKey(reservation, plan)) ?? []).filter(
              (row) => row.roomTypeID === String(reservation.room_id),
            ),
            stay,
            plan.roomRateID,
            settings,
          )
        : null;
      const quotedRoomTotal = Number(quote?.base_rate);
      if (
        offer &&
        Math.abs(roundCurrency(offer.total - quotedRoomTotal)) <=
          CLOUDBEDS_ROUNDING_TOLERANCE
      ) {
        return [];
      }
      return [
        {
          booking_id: reservation.booking_id,
          room_type_id: String(reservation.room_id),
          rate_id: plan.roomRateID,
          rate_code: quote?.rate_code ?? null,
          promo_code: plan.promoCode ?? null,
          promo_code_allowed: promoCodeAllowed(plan),
          quoted_room_total: quotedRoomTotal,
          offered_room_total: offer?.total ?? null,
        },
      ];
    });
    if (refused.length > 0) {
      logger.error(
        `${logPrefix}: the quoted rate plan is no longer sold at the quoted price; nothing was booked`,
        { stay, refused },
      );
      logKpi({
        stat: KpiStat.CloudbedsRatePlanNoLongerOffered,
        value: refused.length,
        contextName: 'cloudbedsReservationService',
        clientId: ctx.hotelId,
        contextId: rooms[0]?.reservation.booking_id,
      });
      throw new BadRequestError(RATE_PLAN_CHANGED_MESSAGE);
    }
    logger.info(`${logPrefix}: quoted rate plans are still offered`, {
      booking_ids: rooms.map(({ reservation }) => reservation.booking_id),
      rate_plans: quotedPlans,
    });
    return quotedPlans;
  }

  /**
   * After a booking on quoted rate plans, Cloudbeds' `grandTotal` (rooms,
   * taxes and fees; a pet fee is posted later as an item) should equal the
   * quoted total without the pet fee. A difference means Cloudbeds priced the
   * stay differently from the quote: the booking is kept, the charge at
   * booking stays capped by the quote, and the team is alerted. A room quoted
   * before the hotel opted in has no `total_before_pet_fee`; without pets its
   * `total_amount` is that total, but with pets it includes a pet fee the
   * quote doesn't itemise. `grandTotal` covers the whole reservation, so such
   * a room can't be left out of it either, and the check is skipped.
   */
  private checkBookedTotalMatchesQuote(
    response: CloudbedsPostReservationResponseData,
    rooms: { quote: PMSQuote | undefined; numPets: number }[],
    hotelId: string,
    contextName: string,
    logPrefix = contextName,
  ): void {
    const quotes = rooms.map(({ quote }) => quote);
    const roomsWithUnknownPetFee = rooms.filter(
      ({ quote, numPets }) =>
        quote?.total_before_pet_fee == null && numPets > 0,
    ).length;
    if (roomsWithUnknownPetFee > 0) {
      logger.warn(
        `${logPrefix}: ${roomsWithUnknownPetFee} room(s) quoted before public rate plans include a pet fee that Cloudbeds only gets later; the booked total was not checked against the quote`,
        {
          cloudbeds_reservation_id: response.reservationID,
          grandTotal: response.grandTotal,
        },
      );
      return;
    }
    const grandTotal = Number(response.grandTotal ?? Number.NaN);
    const quotedTotal = roundCurrency(
      quotes.reduce(
        (sum, quote) =>
          sum + Number(quote?.total_before_pet_fee ?? quote?.total_amount ?? 0),
        0,
      ),
    );
    if (!Number.isFinite(grandTotal)) {
      logger.warn(
        `${logPrefix}: Cloudbeds returned no grandTotal; the booked price could not be checked against the quote`,
        { cloudbeds_reservation_id: response.reservationID, quotedTotal },
      );
      return;
    }
    const difference = roundCurrency(grandTotal - quotedTotal);
    if (Math.abs(difference) <= CLOUDBEDS_ROUNDING_TOLERANCE) {
      logger.info(`${logPrefix}: Cloudbeds total matches the quote`, {
        cloudbeds_reservation_id: response.reservationID,
        grandTotal,
        quotedTotal,
      });
      return;
    }
    logger.error(
      `${logPrefix}: CRITICAL - Cloudbeds reservation ${response.reservationID} totals ${grandTotal} but the guest was quoted ${quotedTotal} (difference ${difference}). Check the rate plan and folio in Cloudbeds.`,
      {
        cloudbeds_reservation_id: response.reservationID,
        grandTotal,
        quotedTotal,
        difference,
        rate_ids: quotes.map((quote) => quote?.rate_id ?? null),
        rate_codes: quotes.map((quote) => quote?.rate_code ?? null),
      },
    );
    logKpi({
      stat: KpiStat.PmsQuotedPriceMismatch,
      value: 1,
      contextName,
      clientId: hotelId,
      contextId: response.reservationID,
    });
  }

  /**
   * processCloudbedsSubReservation step 2b: one free physical room for each
   * Dextr room whose type is in `typesNeedingRoomID`, in the same order
   * (undefined for the other rooms). getRooms with startDate/endDate returns
   * only rooms unassigned for that stay; virtual and blocked rooms are
   * skipped. Throws when a room type has fewer free rooms than the booking
   * needs.
   *
   * Cloudbeds only honours rooms[].roomID when room assignment is enabled in
   * the property's MyBookings settings; otherwise it books the room
   * unassigned and step 2e catches the missing rooms.
   */
  private async pickFreeRoomIds(
    reservations: ReservationDTO[],
    roomTypeIDs: string[],
    typesNeedingRoomID: Set<string>,
    stay: { propertyID: string; startDate: string; endDate: string },
    ctx: { apiToken: string; hotelId: string },
    logPrefix: string,
  ): Promise<(string | undefined)[]> {
    const uniqueTypes = [...typesNeedingRoomID];
    const properties = await this.client.getRooms(
      {
        propertyIDs: stay.propertyID,
        roomTypeID: uniqueTypes.join(','),
        startDate: stay.startDate,
        endDate: stay.endDate,
        pageSize: 100,
      },
      ctx,
    );

    const freeByType = new Map<string, string[]>();
    for (const room of properties.flatMap((p) => p.rooms ?? [])) {
      if (room.isVirtual || room.roomBlocked) continue;
      const type = String(room.roomTypeID);
      if (!uniqueTypes.includes(type)) continue;
      freeByType.set(type, [
        ...(freeByType.get(type) ?? []),
        String(room.roomID),
      ]);
    }
    logger.info(`${logPrefix}: free physical rooms for the stay`, {
      startDate: stay.startDate,
      endDate: stay.endDate,
      free_rooms: Object.fromEntries(freeByType),
    });

    return reservations.map((r, i) => {
      if (!typesNeedingRoomID.has(roomTypeIDs[i])) return undefined;
      const roomID = freeByType.get(roomTypeIDs[i])?.shift();
      if (!roomID) {
        throw new BadRequestError(
          `${logPrefix}: no free physical room of type ${roomTypeIDs[i]} left for ${r.booking_id} (${stay.startDate} to ${stay.endDate})`,
        );
      }
      return roomID;
    });
  }

  /**
   * Builds the single-room `postReservation` body. Shared by createReservation
   * and createReservationsForBooking (processCloudbedsSubReservation), which
   * replaces the rooms/adults/children arrays with one entry per room.
   */
  private buildPostReservationPayload(
    params: CreateReservationParams,
    propertyID: string,
    roomTypeID: string,
    sourceId: string | null | undefined,
    ratePlan?: CloudbedsRatePlanBooking,
    roomID?: string,
  ): CloudbedsPostReservationRequest {
    const { reservation, customer } = params;
    const startDate = dayjs(reservation.check_in).format('YYYY-MM-DD');
    const endDate = dayjs(reservation.check_out).format('YYYY-MM-DD');

    const cardToken = config.CLOUDBEDS_CARD_TOKEN_ENABLED
      ? customer.payment_provider_customer_id
      : undefined;
    const paymentAuthorizationCode = config.CLOUDBEDS_CARD_TOKEN_ENABLED
      ? reservation.payments
          ?.filter(
            (payment) =>
              payment.payment_provider === PaymentProvider.STRIPE &&
              payment.booking_confirmation_id,
          )
          .sort(
            (a, b) =>
              (a.created_at?.getTime() ?? 0) - (b.created_at?.getTime() ?? 0),
          )[0]?.booking_confirmation_id
      : undefined;

    return {
      propertyID,
      startDate,
      endDate,
      guestFirstName: customer.first_name ?? '',
      guestLastName: customer.last_name ?? '',
      guestEmail: customer.email,
      guestPhone: customer.phone_number,
      guestCountry: customer.address?.country,
      guestZip: customer.address?.postal_code,
      guestState: customer.address?.state_or_province,
      guestCity: customer.address?.city,
      rooms: [
        {
          roomTypeID,
          quantity: 1,
          ...(roomID && { roomID }),
          ...(ratePlan && { roomRateID: ratePlan.roomRateID }),
        },
      ],
      adults: [
        {
          roomTypeID,
          quantity: reservation.num_adults,
          ...(roomID && { roomID }),
        },
      ],
      children: [
        {
          roomTypeID,
          quantity: reservation.num_children ?? 0,
          ...(roomID && { roomID }),
        },
      ],
      paymentMethod: cardToken ? 'credit' : 'cash',
      ...(cardToken && { cardToken }),
      ...(cardToken &&
        paymentAuthorizationCode && { paymentAuthorizationCode }),
      thirdPartyIdentifier: reservation.booking_id,
      ...(sourceId && { sourceID: sourceId }),
      specialRequests: reservation.customer_special_request,
      sendEmailConfirmation: true,
      ...(ratePlan?.promoCode && { promoCode: ratePlan.promoCode }),
    };
  }

  /**
   * Fetches the property's pet-fee item and posts it to an existing reservation
   * via `POST /postItem`. Failures are logged but never re-thrown so that a
   * successfully created reservation is never rolled back.
   *
   * Quantity resolution:
   * - Strategy configured: strategyFee / itemUnitPrice (rounded).
   * - No strategy: 1 (Cloudbeds item price is treated as a flat fee).
   */
  private async linkPetFeeToReservation({
    propertyID,
    reservationID,
    numPets,
    checkIn,
    checkOut,
    roomTypeID,
    quote,
    apiToken,
    hotelId,
    bookingId,
  }: {
    propertyID: string;
    reservationID: string;
    numPets: number;
    checkIn: string;
    checkOut: string;
    roomTypeID: string;
    quote: {
      base_rate: number;
      taxes: number;
      fees: number;
      total_amount: number;
      amount_charged: number;
    };
    apiToken: string;
    hotelId: string;
    bookingId?: string;
  }): Promise<void> {
    try {
      const hotelConfig =
        await hotelConfigurationService.getHotelConfigurationByHotelId(hotelId);
      const petFeeItem = await this.fetchPetFeeItem(
        propertyID,
        apiToken,
        hotelId,
        hotelConfig?.pet_fee_configuration?.cloudbeds_item_id,
      );

      if (!petFeeItem) {
        logger.warn(
          'CloudbedsReservationService.linkPetFeeToReservation: no pet fee item found, skipping postItem',
          {
            propertyID,
            reservationID,
            hotelId,
            bookingId,
            numPets,
          },
        );
        return;
      }

      const strategy = getPetFeeStrategy(
        hotelId,
        hotelConfig?.pet_fee_configuration,
        roomTypeID,
      );

      let itemQuantity: number;
      if (strategy) {
        const pricingQuote: CloudbedsPetFeeQuote = {
          check_in: checkIn,
          check_out: checkOut,
          unit_group_id: roomTypeID,
          base_rate: quote.base_rate,
          taxes: quote.taxes,
          fees: quote.fees,
          total_amount: quote.total_amount,
          amountCharged: quote.amount_charged,
        };
        const strategyFee = strategy.calculatePetFee(pricingQuote, numPets);
        const itemUnitPrice = petFeeItem.grandTotal ?? petFeeItem.price;
        itemQuantity =
          itemUnitPrice > 0 ? Math.round(strategyFee / itemUnitPrice) : 0;
      } else {
        itemQuantity = 1;
      }

      const postItemPayload: CloudbedsPostItemRequest = {
        propertyID,
        reservationID,
        itemID: petFeeItem.itemID,
        itemQuantity,
      };

      const result = await this.client.postItem(postItemPayload, {
        apiToken,
        hotelId,
      });

      logger.info(
        'CloudbedsReservationService.linkPetFeeToReservation: pet fee item linked',
        {
          reservationID,
          hotelId,
          bookingId,
          numPets,
          itemQuantity,
          usingStrategy: Boolean(strategy),
          itemID: petFeeItem.itemID,
          soldProductID: result.soldProductID,
          transactionID: result.transactionID,
        },
      );
    } catch (error) {
      logger.error(
        'CloudbedsReservationService.linkPetFeeToReservation: failed to post pet fee item',
        {
          propertyID,
          reservationID,
          hotelId,
          bookingId,
          error: (error as Error)?.message,
        },
      );
    }
  }

  async cancelReservation(params: {
    business_id: string;
    external_id: string;
    internal_id: string;
    reason?: string;
  }): Promise<{ status: boolean; reservation_id: string }> {
    const validated = validateCancelReservationParams(params);

    // Business ID alone cannot resolve credentials — cancellation is
    // invoked with the full reservation context, so look up the hotel via
    // its business id to get the API token.
    const hotel = await hotelService.getHotelByBusinessId(
      validated.business_id,
    );
    if (!hotel) {
      throw new NoDataError(
        `CloudbedsReservationService.cancelReservation: Hotel not found for business_id ${validated.business_id}`,
      );
    }
    const credentials = await resolveCloudbedsCredentials(hotel);

    const response = await this.client.putReservation(
      {
        propertyID: credentials.propertyID,
        reservationID: validated.external_id,
        status: 'canceled',
        reason: validated.reason,
      },
      { apiToken: credentials.apiToken, hotelId: credentials.hotelId },
    );

    logger.info(
      'CloudbedsReservationService.cancelReservation: reservation cancelled',
      {
        external_id: validated.external_id,
        status: response.status,
      },
    );

    logKpi({
      stat: KpiStat.CloudbedsReservationCancelled,
      value: 1,
      contextName: 'cloudbedsReservationService',
      clientId: credentials.hotelId,
      contextId: validated.external_id,
    });

    return {
      status: true,
      reservation_id: response.reservationID,
    };
  }

  async modifyReservation(
    existingReservation: ReservationDTO,
    newCheckIn: string,
    newCheckOut: string,
    _discount: unknown,
    newRoomTypeId?: number | string,
    newRateId?: number,
  ): Promise<PMSQuote> {
    const externalId = existingReservation.external_id;
    if (!externalId) {
      throw new BadRequestError(
        'CloudbedsReservationService.modifyReservation: external_id is required',
      );
    }

    const hotelId =
      existingReservation.hotel?.id ?? existingReservation.hotel_id;
    if (!hotelId) {
      throw new NoDataError(
        'CloudbedsReservationService.modifyReservation: hotel_id is required',
      );
    }

    const credentials = await resolveCloudbedsCredentials(hotelId);
    const { propertyID, apiToken, hotelId: credHotelId } = credentials;

    const roomTypeID = String(newRoomTypeId ?? existingReservation.room_id);

    const rooms: CloudbedsPutReservationRoomEntry[] = [
      {
        roomTypeID,
        checkinDate: newCheckIn,
        checkoutDate: newCheckOut,
        adults: existingReservation.num_adults,
        children: existingReservation.num_children ?? 0,
        ...(newRateId && { rateID: String(newRateId) }),
      },
    ];

    logger.info(
      'CloudbedsReservationService.modifyReservation: modifying reservation',
      {
        reservationID: externalId,
        roomTypeID,
        checkinDate: newCheckIn,
        checkoutDate: newCheckOut,
        newRoomTypeId,
        newRateId,
      },
    );

    await this.client.putReservation(
      { propertyID, reservationID: externalId, rooms },
      { apiToken, hotelId: credHotelId },
    );

    const quote = await this.getQuoteForModification(
      {
        ...existingReservation,
        ...(newRoomTypeId && { room_id: newRoomTypeId }),
      } as ReservationDTO,
      newCheckIn,
      newCheckOut,
      null,
    );

    logger.info(
      'CloudbedsReservationService.modifyReservation: reservation modified',
      {
        reservationID: externalId,
        total_amount: quote.total_amount,
      },
    );

    return quote;
  }

  // ========== VALIDATION ==========

  /**
   * New bookings pass stay dates as their original `YYYY-MM-DD` strings;
   * reservations loaded from Postgres `date` columns arrive as local-midnight
   * Dates. Strings are kept as-is because parsing one into a Date yields UTC
   * midnight, which formats to the previous day in timezones behind UTC.
   */
  private toStayDate(value: Date | string): string {
    return typeof value === 'string'
      ? value
      : dayjs(value).format('YYYY-MM-DD');
  }

  /**
   * The base plan's availability (getRoomTypes). getRoomTypes intermittently
   * errors for same-day check-ins (the bug the V2 availability routes work
   * around). Cloudbeds gives no distinct error for it, so any same-day API
   * failure is retried via getAvailableRoomTypes, rethrowing the original
   * error if that fails too.
   */
  private async fetchBaseRoomTypes(
    roomTypesQuery: CloudbedsGetRoomTypesQuery,
    ctx: { apiToken: string; hotelId: string },
    hotelTimezone: string,
  ): Promise<CloudbedsRoomType[]> {
    try {
      return await this.client.getRoomTypes(roomTypesQuery, ctx);
    } catch (error) {
      const isSameDayCheckIn =
        roomTypesQuery.startDate ===
        dayjs().tz(hotelTimezone).format('YYYY-MM-DD');
      if (!(error instanceof CloudbedsAPIError) || !isSameDayCheckIn) {
        throw error;
      }
      logger.warn(
        'CloudbedsReservationService.validateRoomAvailability: getRoomTypes failed for a same-day check-in, retrying with getAvailableRoomTypes',
        {
          hotelId: ctx.hotelId,
          propertyID: roomTypesQuery.propertyIDs,
          error: error.message,
        },
      );
      try {
        return await this.client.getAvailableRoomTypes(roomTypesQuery, ctx);
      } catch (fallbackError) {
        logger.error(
          'CloudbedsReservationService.validateRoomAvailability: getAvailableRoomTypes fallback also failed',
          {
            hotelId: ctx.hotelId,
            propertyID: roomTypesQuery.propertyIDs,
            error: (fallbackError as Error).message,
          },
        );
        throw error;
      }
    }
  }

  /**
   * Validates that the rooms required for the given reservations are
   * still bookable against the live Cloudbeds inventory. Throws when any
   * room type has insufficient remaining availability.
   */
  async validateRoomAvailability(
    reservations: ReservationDTO[] | null,
  ): Promise<void> {
    if (!reservations || reservations.length === 0) {
      throw new NoDataError(
        'CloudbedsReservationService.validateRoomAvailability: No reservations provided',
      );
    }

    const first = reservations[0];
    if (!first.hotel) {
      throw new NoDataError(
        'CloudbedsReservationService.validateRoomAvailability: reservation missing hotel context',
      );
    }
    const credentials = await resolveCloudbedsCredentials(
      first.hotel as unknown as Hotel,
    );
    const { propertyID, apiToken, hotelId } = credentials;

    const stay = {
      propertyIDs: propertyID,
      startDate: this.toStayDate(first.check_in),
      endDate: this.toStayDate(first.check_out),
      adults: first.num_adults,
      children: first.num_children ?? 0,
    };
    const ctx = { apiToken, hotelId };

    // A room type counts as bookable when the base plan sells it (getRoomTypes,
    // as before) or, for hotels with `rate_code_config.public_rate_plans`, one
    // of the hotel's public plans sells it for the whole stay (the plans the
    // quote picks from, and which createReservation books on). getRoomTypes
    // alone refused stays such a plan allows but the base plan's minimum stay
    // rules out (a 1-night Saturday on Book Direct), after they were quoted.
    // Other hotels book on the base plan, so they keep the base plan check
    // only. A failed rate plan lookup leaves the base plan check as it was.
    const hotelConfig =
      await hotelConfigurationService.getHotelConfigurationByHotelId(hotelId);
    const publicRatePlans = publicRatePlanSettings(
      hotelConfig?.rate_code_config,
    );
    const [baseRoomTypes, ratePlanRows] = await Promise.all([
      this.fetchBaseRoomTypes(
        validateGetRoomTypesQuery(stay),
        ctx,
        first.hotel.timezone,
      ),
      publicRatePlans
        ? this.client
            .getAvailableRoomTypesWithRatePlans(
              validateGetAvailableRoomTypesQuery(stay),
              ctx,
            )
            .then((rows) =>
              listPublicRatePlans(
                rows,
                { startDate: stay.startDate, endDate: stay.endDate },
                publicRatePlans,
              ).map((plan) => plan.row),
            )
            .catch((error: Error) => {
              logger.warn(
                'CloudbedsReservationService.validateRoomAvailability: rate plan availability failed, checking the base plan only',
                { hotelId, propertyID, error: error.message },
              );
              return [] as CloudbedsRoomType[];
            })
        : Promise.resolve([] as CloudbedsRoomType[]),
    ]);
    const roomTypesData = [...baseRoomTypes, ...ratePlanRows];

    if (roomTypesData.length === 0) {
      throw new CloudbedsRoomUnavailableError(
        'The selected room(s) are no longer available for the requested dates',
      );
    }

    const availabilityByType = unitsByRoomType(roomTypesData);

    const requiredPerType = new Map<string, number>();
    for (const r of reservations) {
      const typeId = String(r.room_id);
      requiredPerType.set(typeId, (requiredPerType.get(typeId) ?? 0) + 1);
    }

    for (const [typeId, requiredCount] of requiredPerType.entries()) {
      const actual = availabilityByType.get(typeId) ?? 0;
      if (actual < requiredCount) {
        throw new CloudbedsRoomUnavailableError(
          `Room type ${typeId} is no longer available for the requested dates`,
        );
      }
    }
  }

  /**
   * Looks up a Cloudbeds reservation by PMS reservation id when no local row exists.
   */
  async lookupReservationsById(
    hotel: HotelModel,
    reservationId: string,
  ): Promise<ReservationDTO[]> {
    try {
      const credentials = await resolveCloudbedsCredentials(
        hotel as unknown as Hotel,
      );
      const ctx = {
        apiToken: credentials.apiToken,
        hotelId: credentials.hotelId,
      };

      const [byIdResult, bySourceResult] = await Promise.allSettled([
        this.client.getReservation(
          { propertyID: credentials.propertyID, reservationID: reservationId },
          ctx,
        ),
        this.client.getReservationsBySource(
          {
            propertyID: credentials.propertyID,
            sourceReservationId: reservationId,
            includeGuestsDetails: true,
          },
          ctx,
        ),
      ]);

      const reservation =
        (byIdResult.status === 'fulfilled' ? byIdResult.value : undefined) ??
        (bySourceResult.status === 'fulfilled' &&
        bySourceResult.value.length > 0
          ? bySourceResult.value[0]
          : undefined);

      if (!reservation) {
        logger.warn(
          'CloudbedsReservationService.lookupReservationsById: no results from either lookup',
          {
            hotelId: hotel.id,
            reservationId,
          },
        );
        logKpi({
          stat: KpiStat.CloudbedsReservationLookupNoResult,
          value: 1,
          contextName: 'cloudbedsReservationService',
          clientId: hotel.id,
          contextId: reservationId,
        });
        return [];
      }

      logKpi({
        stat: KpiStat.CloudbedsReservationLookupSuccess,
        value: 1,
        contextName: 'cloudbedsReservationService',
        clientId: hotel.id,
        contextId: reservationId,
      });

      const { configuration } =
        await hotelService.getHotelWithConfigurationsAndChannels(hotel.id);

      return [
        mapCloudbedsGetReservationToReservationDTO(
          reservation,
          hotel,
          configuration,
        ),
      ];
    } catch (error) {
      logger.error(
        'CloudbedsReservationService.lookupReservationsById failed',
        {
          error,
          hotelId: hotel.id,
          reservationId,
        },
      );
      return [];
    }
  }

  /** {@link IPMSReservationService.getBookedRates}: {@link readCloudbedsBookedRates} with this service's client. */
  getBookedRates(
    hotel: HotelModel,
    reservationIds: string[],
    timeoutMs?: number,
  ): Promise<Map<string, BookedRate>> {
    return readCloudbedsBookedRates(
      {
        resolveCredentials: (target) =>
          resolveCloudbedsCredentials(target as unknown as Hotel),
        getReservationsWithRateDetails: (query, ctx) =>
          this.client.getReservationsWithRateDetails(query, ctx),
      },
      hotel,
      reservationIds,
      timeoutMs,
    );
  }

  /** {@link IPMSReservationService.getStayHistoryByPhone}: {@link readCloudbedsStayHistory} with this service's client. */
  getStayHistoryByPhone(
    hotel: HotelModel,
    request: StayHistoryRequest,
  ): Promise<StayHistoryByPhone> {
    return readCloudbedsStayHistory(
      {
        resolveCredentials: (target) =>
          resolveCloudbedsCredentials(target as unknown as Hotel),
        getGuestList: (query, ctx, options) =>
          this.client.getGuestList(query, ctx, options),
        getReservationsByGuestId: (query, ctx, options) =>
          this.client.getReservationsByGuestId(query, ctx, options),
      },
      hotel,
      request,
    );
  }

  async lookupReservationsByPhone(
    _hotel: HotelModel,
    _phoneNumber: string,
    _maxResults?: number,
  ): Promise<ReservationDTO[]> {
    throw new Error('CloudBeds: lookupReservationsByPhone not implemented ');
  }

  async getExternalModificationInfo(
    reservationDetails: ReservationDTO,
    newCheckIn: string,
    newCheckOut: string,
    newRoomTypeId?: number | string,
    newRateId?: number,
  ): Promise<ExternalModificationInfo> {
    const existingCheckIn = dayjs
      .utc(reservationDetails.check_in)
      .format('YYYY-MM-DD');
    const existingCheckOut = dayjs
      .utc(reservationDetails.check_out)
      .format('YYYY-MM-DD');
    const roomChanged = !!newRoomTypeId;
    const existingRateId = Number(reservationDetails.rate_id) || 0;

    const scenario = determineDateModificationScenario(
      existingCheckIn,
      existingCheckOut,
      newCheckIn,
      newCheckOut,
    );

    const zeroResult = (
      overrides: Partial<ExternalModificationInfo> = {},
    ): ExternalModificationInfo => ({
      scenario,
      pricingDelta: 0,
      available: true,
      rate_id: newRateId ?? existingRateId,
      rate_code: '',
      room_type_id: newRoomTypeId ?? reservationDetails.room_id,
      adults: reservationDetails.num_adults,
      children: reservationDetails.num_children ?? 0,
      currency: reservationDetails.hotel?.currency ?? 'USD',
      newDateBreakdown: [],
      ...overrides,
    });

    if (scenario === 'same_dates' && !roomChanged) {
      return zeroResult();
    }

    if (scenario === 'stay_reduction' && !roomChanged) {
      return zeroResult();
    }

    const hotelId = reservationDetails.hotel?.id ?? reservationDetails.hotel_id;
    if (!hotelId) {
      throw new NoDataError(
        'CloudbedsReservationService.getExternalModificationInfo: hotel_id is required',
      );
    }

    const hotel = await hotelService.getHotelById(hotelId);
    if (!hotel) {
      throw new NoDataError(
        `CloudbedsReservationService.getExternalModificationInfo: Hotel not found for hotel_id ${hotelId}`,
      );
    }

    const currency = hotel.currency;
    const credentials = await resolveCloudbedsCredentials(hotel);
    const { propertyID, apiToken, hotelId: credHotelId } = credentials;
    const roomTypeID = String(newRoomTypeId ?? reservationDetails.room_id);

    // Identify dates that need fresh pricing: dates NOT in the existing
    // booking range, or ALL dates when the room type is changing.
    const existingDateSet = new Set<string>();
    let cursor = dayjs(existingCheckIn);
    while (cursor.isBefore(dayjs(existingCheckOut))) {
      existingDateSet.add(cursor.format('YYYY-MM-DD'));
      cursor = cursor.add(1, 'day');
    }

    const newDateStrings: string[] = [];
    cursor = dayjs(newCheckIn);
    const checkOutDay = dayjs(newCheckOut);
    while (cursor.isBefore(checkOutDay)) {
      const dateStr = cursor.format('YYYY-MM-DD');
      if (roomChanged || !existingDateSet.has(dateStr)) {
        newDateStrings.push(dateStr);
      }
      cursor = cursor.add(1, 'day');
    }

    if (newDateStrings.length === 0) {
      return zeroResult({ currency });
    }

    // Fetch rates only for new dates, grouped into contiguous ranges
    const freshEntries: CloudbedsRateDetailed[] = [];
    try {
      const contiguousRanges = groupContiguousDates(newDateStrings);
      const rangeResults = await Promise.all(
        contiguousRanges.map(async (range) => {
          const startDate = range[0];
          const endDate = dayjs(range[range.length - 1])
            .add(1, 'day')
            .format('YYYY-MM-DD');
          const rateResponse = await this.client.getRate(
            validateGetRateQuery({
              propertyID,
              roomTypeID,
              startDate,
              endDate,
              adults: reservationDetails.num_adults,
              children: reservationDetails.num_children ?? 0,
              detailedRates: true,
            }),
            { apiToken, hotelId: credHotelId },
          );
          if (!rateResponse || Number(rateResponse.roomsAvailable) === 0) {
            throw new CloudbedsRoomUnavailableError('Room not available');
          }
          return rateResponse?.roomRateDetailed ?? [];
        }),
      );
      for (const entries of rangeResults) {
        freshEntries.push(...entries);
      }
    } catch {
      return zeroResult({ available: false, currency });
    }

    const newDateBreakdown: ExternalModificationDateEntry[] = [];
    let additionalAmount = 0;
    for (const dr of freshEntries) {
      const drRate = parseFloat(String(dr.rate)) || 0;
      additionalAmount += drRate;
      newDateBreakdown.push({
        date: dr.date,
        room_type: reservationDetails.room_type ?? roomTypeID,
        rate_code: '',
        amount: drRate,
        currency,
      });
    }

    return {
      scenario,
      pricingDelta: roundCurrency(additionalAmount),
      available: true,
      rate_id: newRateId ?? existingRateId,
      rate_code: '',
      room_type_id: newRoomTypeId ?? reservationDetails.room_id,
      adults: reservationDetails.num_adults,
      children: reservationDetails.num_children ?? 0,
      currency,
      newDateBreakdown,
    };
  }

  async modifyExternalDirectReservation(
    reservationDetails: ReservationDTO,
    newCheckIn: string,
    newCheckOut: string,
    newRoomTypeId?: number | string,
    newRateId?: number,
  ): Promise<ExternalModificationInfo> {
    const externalId = reservationDetails.external_id;
    if (!externalId) {
      throw new BadRequestError(
        'CloudbedsReservationService.modifyExternalDirectReservation: external_id is required',
      );
    }

    if (newRateId && !newRoomTypeId) {
      throw new BadRequestError(
        'CloudbedsReservationService.modifyExternalDirectReservation: newRateId can only be specified when newRoomTypeId is also provided',
      );
    }

    const hotelId = reservationDetails.hotel?.id ?? reservationDetails.hotel_id;
    if (!hotelId) {
      throw new NoDataError(
        'CloudbedsReservationService.modifyExternalDirectReservation: hotel_id is required',
      );
    }

    const credentials = await resolveCloudbedsCredentials(hotelId);
    const { propertyID, apiToken, hotelId: credHotelId } = credentials;

    const fullReservation = await this.client.getReservation(
      { propertyID, reservationID: externalId },
      { apiToken, hotelId: credHotelId },
    );

    const additionalItems = Number(
      fullReservation.balanceDetailed?.additionalItems ?? 0,
    );
    if (additionalItems > 0) {
      throw new BadRequestError(
        'This reservation has additional items (add-ons) and cannot be modified through Dextr. Please modify it directly in Cloudbeds.',
      );
    }

    const info = await this.getExternalModificationInfo(
      reservationDetails,
      newCheckIn,
      newCheckOut,
      newRoomTypeId,
      newRateId,
    );

    const roomChanged = !!newRoomTypeId;
    if ((info.scenario === 'same_dates' && !roomChanged) || !info.available) {
      return info;
    }

    const roomTypeID = String(newRoomTypeId ?? reservationDetails.room_id);

    const rooms: CloudbedsPutReservationRoomEntry[] = [
      {
        roomTypeID,
        checkinDate: newCheckIn,
        checkoutDate: newCheckOut,
        adults: reservationDetails.num_adults,
        children: reservationDetails.num_children ?? 0,
        ...(newRateId && { rateID: String(newRateId) }),
      },
    ];

    logger.info(
      'CloudbedsReservationService.modifyExternalDirectReservation: modifying external reservation',
      {
        reservationID: externalId,
        roomTypeID,
        checkinDate: newCheckIn,
        checkoutDate: newCheckOut,
      },
    );

    await this.client.putReservation(
      { propertyID, reservationID: externalId, rooms },
      { apiToken, hotelId: credHotelId },
    );

    logger.info(
      'CloudbedsReservationService.modifyExternalDirectReservation: external reservation modified',
      {
        reservationID: externalId,
        pricingDelta: info.pricingDelta,
      },
    );

    return info;
  }

  async cancelExternalDirectReservation(
    reservationDetails: ReservationDTO,
    reason?: string,
  ): Promise<{ status: boolean; reservation_id: string }> {
    try {
      const externalId = reservationDetails.external_id;
      if (!externalId) {
        throw new BadRequestError(
          'CloudbedsReservationService.cancelExternalDirectReservation: external_id is required',
        );
      }

      const businessId = reservationDetails.business_id?.toString();
      if (!businessId) {
        throw new BadRequestError(
          'CloudbedsReservationService.cancelExternalDirectReservation: business_id is required',
        );
      }

      logger.info(
        'CloudbedsReservationService.cancelExternalDirectReservation: cancelling external reservation',
        {
          external_id: externalId,
          booking_id: reservationDetails.booking_id,
        },
      );

      return await this.cancelReservation({
        business_id: businessId,
        external_id: externalId,
        internal_id: reservationDetails.booking_id,
        reason,
      });
    } catch (error) {
      logger.error(
        'CloudbedsReservationService.cancelExternalDirectReservation: failed',
        {
          error: (error as Error)?.message,
          booking_id: reservationDetails.booking_id,
          external_id: reservationDetails.external_id,
        },
      );
      throw error;
    }
  }

  async getRateIdByCode(..._args: any[]): Promise<undefined> {
    return undefined;
  }

  async validateMultiRoomOccupancy(
    peoplePerRoom: PeoplePerRoom,
    roomsInfo: { rooms: CloudbedsRoomInfo[] },
    _hotelId: string,
  ): Promise<void> {
    if (!roomsInfo || !Array.isArray(roomsInfo.rooms)) {
      throw new BadRequestError('Invalid rooms information provided');
    }
    const roomMap = new Map(roomsInfo.rooms.map((r) => [String(r.room_id), r]));
    const inputRoomIds = Array.from(new Set(Object.keys(peoplePerRoom)));

    for (const roomId of inputRoomIds) {
      const room = roomMap.get(roomId);
      if (!room) {
        throw new BadRequestError(`Invalid room type id: ${roomId}`);
      }

      const occupantGroups = peoplePerRoom[roomId];
      if (!Array.isArray(occupantGroups)) {
        throw new BadRequestError(
          `Invalid occupant groups for room type id: ${roomId}`,
        );
      }
      for (const occupantGroup of occupantGroups) {
        if (occupantGroup.num_adults < 1) {
          throw new BadRequestError(
            `${room.room_name}: At least one adult is required per room`,
          );
        }

        const totalGuests =
          occupantGroup.num_adults + occupantGroup.num_children;
        if (room.max_occupancy != null && totalGuests > room.max_occupancy) {
          throw new BadRequestError(
            `${room.room_name}: Total guests (${totalGuests}) exceeds maximum occupancy (${room.max_occupancy})`,
          );
        }

        if (
          room.max_adults != null &&
          occupantGroup.num_adults > room.max_adults
        ) {
          throw new BadRequestError(
            `${room.room_name}: Adults (${occupantGroup.num_adults}) exceeds maximum adults (${room.max_adults})`,
          );
        }

        if (
          room.max_children != null &&
          occupantGroup.num_children > room.max_children
        ) {
          throw new BadRequestError(
            `${room.room_name}: Children (${occupantGroup.num_children}) exceeds maximum children (${room.max_children})`,
          );
        }
      }
    }
  }

  // TODO: Implement discount support for Cloudbeds when required.
  shouldFetchDiscount(): boolean {
    return false;
  }

  // TODO: Implement PMS-specific partner notes for Cloudbeds when required.
  buildPartnerNotes(_context: ReservationNotesContext): string | null {
    return null;
  }

  /**
   * Looks up Cloudbeds reservations by guest name when no local row exists.
   */
  async lookupReservationsByGuestQueryFromPms(
    hotel: HotelModel,
    guestName: string,
    timeoutMs: number = 12 * 1000,
  ): Promise<ReservationDTO[]> {
    const trimmedGuestName = guestName.trim();
    if (trimmedGuestName.length < 2) {
      return [];
    }

    return withTimeoutWithFallback(
      () =>
        this.lookupReservationsByGuestQueryFromPmsUncapped(
          hotel,
          trimmedGuestName,
        ),
      timeoutMs,
      [],
      () => {
        logger.error(
          `lookupReservationsByGuestQueryFromPms timed out after ${timeoutMs}ms. ${JSON.stringify({ guestName: trimmedGuestName })}`,
        );
      },
    );
  }

  private async lookupReservationsByGuestQueryFromPmsUncapped(
    hotel: HotelModel,
    trimmedGuestName: string,
  ): Promise<ReservationDTO[]> {
    try {
      const credentials = await resolveCloudbedsCredentials(
        hotel as unknown as Hotel,
      );
      const ctx = {
        apiToken: credentials.apiToken,
        hotelId: credentials.hotelId,
      };
      const nameParts = trimmedGuestName
        .split(/\s+/)
        .filter((part) => part.length > 0);

      const reservations =
        nameParts.length === 1
          ? await this.client.getReservationsByGuestName(
              {
                propertyID: credentials.propertyID,
                lastName: trimmedGuestName,
                includeGuestsDetails: true,
              },
              ctx,
            )
          : await this.client.getReservationsByGuestName(
              {
                propertyID: credentials.propertyID,
                firstName: nameParts.slice(0, -1).join(' '),
                lastName: nameParts[nameParts.length - 1],
                includeGuestsDetails: true,
              },
              ctx,
            );

      if (!reservations.length) {
        return [];
      }

      const { configuration } =
        await hotelService.getHotelWithConfigurationsAndChannels(hotel.id);

      return reservations.map((reservation) =>
        mapCloudbedsGetReservationToReservationDTO(
          reservation,
          hotel,
          configuration,
        ),
      );
    } catch (error) {
      logger.error(
        'CloudbedsReservationService.lookupReservationsByGuestQueryFromPms failed',
        {
          error,
          hotelId: hotel.id,
          guestName: trimmedGuestName,
        },
      );
      return [];
    }
  }

  /**
   * Looks up Cloudbeds reservations by last name only, returning the raw
   * API response (unlike lookupReservationsByGuestQueryFromPms, which maps
   * to ReservationDTO and drops the `balance` field). Unlike that method, a
   * single-word query is never treated as a first name here — callers that
   * already know they have a last name and need its actual balance (e.g.
   * Prospector Inn's door-code payment guard) should use this instead.
   */
  async getReservationsByExactLastNameFromCloudbeds(
    hotel: HotelModel,
    lastName: string,
    timeoutMs: number = 12 * 1000,
  ): Promise<CloudbedsGetReservationResponseData[]> {
    const trimmedLastName = lastName.trim();
    if (trimmedLastName.length < 2) {
      return [];
    }

    return withTimeoutWithFallback(
      () =>
        this.getReservationsByExactLastNameFromCloudbedsUncapped(
          hotel,
          trimmedLastName,
        ),
      timeoutMs,
      [],
      () => {
        logger.error(
          `getReservationsByExactLastNameFromCloudbeds timed out after ${timeoutMs}ms. ${JSON.stringify({ lastName: trimmedLastName })}`,
        );
      },
    );
  }

  private async getReservationsByExactLastNameFromCloudbedsUncapped(
    hotel: HotelModel,
    trimmedLastName: string,
  ): Promise<CloudbedsGetReservationResponseData[]> {
    try {
      const credentials = await resolveCloudbedsCredentials(
        hotel as unknown as Hotel,
      );
      const ctx = {
        apiToken: credentials.apiToken,
        hotelId: credentials.hotelId,
      };

      return await this.client.getReservationsByGuestName(
        {
          propertyID: credentials.propertyID,
          lastName: trimmedLastName,
          includeGuestsDetails: true,
        },
        ctx,
      );
    } catch (error) {
      logger.error(
        'CloudbedsReservationService.getReservationsByExactLastNameFromCloudbeds failed',
        {
          error,
          hotelId: hotel.id,
          lastName: trimmedLastName,
        },
      );
      return [];
    }
  }

  /**
   * Finds a caller's stay by the name they said and a detail they gave,
   * tolerating what speech-to-text does to names: lists the stays checking
   * out on `checkOutDate` (or, given only `reservationIdLastFour`, from
   * yesterday to {@link ID_ENDING_LOOKUP_DAYS_AHEAD} days ahead in the
   * hotel's timezone), 100 a page, up to 10 pages, then keeps the live ones
   * with that id ending that have a guest whose name fits
   * ({@link findReservationsBySpokenName}). Never throws: a lookup Cloudbeds
   * couldn't answer within `timeoutMs` is `failed`, so the caller can fall
   * back to the exact last-name search.
   */
  async findReservationsBySpokenName(
    hotel: HotelModel,
    criteria: SpokenNameLookupRequest,
    timeoutMs: number = 8 * 1000,
  ): Promise<SpokenNameLookup> {
    if (!criteria.checkOutDate && !criteria.reservationIdLastFour) {
      return { status: 'none', candidates: 0 };
    }
    try {
      const { propertyID, apiToken, hotelId } =
        await resolveCloudbedsCredentials(hotel as unknown as Hotel);
      const ctx = { apiToken, hotelId };
      const today = dayjs().tz(hotel.timezone || 'UTC');
      const checkOutFrom =
        criteria.checkOutDate ?? today.subtract(1, 'day').format('YYYY-MM-DD');
      const checkOutTo =
        criteria.checkOutDate ??
        today.add(ID_ENDING_LOOKUP_DAYS_AHEAD, 'day').format('YYYY-MM-DD');

      const rows = await withTimeoutWithFallback<
        CloudbedsGetReservationResponseData[] | null
      >(
        () =>
          this.readReservationPages(
            (pageNumber) =>
              this.client.getReservationsByCheckOutDate(
                {
                  propertyID,
                  checkOutFrom,
                  checkOutTo,
                  includeGuestsDetails: true,
                  pageNumber,
                  pageSize: ARRIVAL_PAGE_SIZE,
                },
                ctx,
              ),
            { hotelId, checkOutFrom, checkOutTo },
            'findReservationsBySpokenName',
          ),
        timeoutMs,
        null,
      );
      if (!rows) {
        logger.warn(
          `CloudbedsReservationService.findReservationsBySpokenName: timed out after ${timeoutMs}ms`,
          { hotelId: hotel.id },
        );
        return { status: 'failed' };
      }

      const outcome = findReservationsBySpokenName(rows, {
        spokenName: criteria.guestName,
        propertyID,
        checkOutDate: criteria.checkOutDate,
        reservationIdLastFour: criteria.reservationIdLastFour,
        callerPhone: criteria.callerPhone,
      });
      if (outcome.status === 'none') {
        return { status: 'none', candidates: rows.length };
      }
      if (outcome.status === 'several') {
        return {
          status: 'several',
          firstNames: outcome.matches.map((match) => match.guest.firstName),
          candidates: rows.length,
        };
      }
      const { configuration } =
        await hotelService.getHotelWithConfigurationsAndChannels(hotel.id);
      return {
        status: 'found',
        reservations: outcome.matches.map((match) =>
          mapCloudbedsGetReservationToReservationDTO(
            match.stay,
            hotel,
            configuration,
          ),
        ),
        exactName: outcome.matches.every((match) => match.exactName),
        byCallerId: outcome.byCallerId,
        candidates: rows.length,
      };
    } catch (error) {
      logger.error(
        'CloudbedsReservationService.findReservationsBySpokenName failed',
        {
          hotelId: hotel.id,
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return { status: 'failed' };
    }
  }

  /**
   * {@link getReservationByIdOrThrow} for callers that treat a failed lookup
   * like a missing reservation: null when Cloudbeds has no such reservation,
   * and also, logged, when the lookup fails.
   */
  async getReservationByIdFromCloudbeds(
    hotel: HotelModel,
    reservationId: string,
    timeoutMs: number = 12 * 1000,
  ): Promise<CloudbedsGetReservationResponseData | null> {
    try {
      return await this.getReservationByIdOrThrow(
        hotel,
        reservationId,
        timeoutMs,
      );
    } catch (error) {
      logger.error(
        'CloudbedsReservationService.getReservationByIdFromCloudbeds failed',
        {
          error,
          hotelId: hotel.id,
          reservationId,
        },
      );
      return null;
    }
  }

  /**
   * Looks up a single Cloudbeds reservation by its Cloudbeds reservation ID,
   * falling back to the third-party/source (OTA) reservation ID Cloudbeds
   * holds as `thirdPartyIdentifier`, and returns the raw API response
   * (including `balance` and `assigned`). Both lookups are fired in parallel,
   * but a direct match is returned without waiting on the source lookup. The
   * whole lookup is bounded by `timeoutMs`.
   *
   * A source match must carry exactly this id and be for this property. A
   * cancelled copy only counts when there is no live one, and an id that more
   * than one live reservation carries throws rather than picking one. The
   * match is read again by its reservation ID, since list rows have no
   * `assigned` rooms.
   *
   * Null only when Cloudbeds answered both lookups and has no such
   * reservation; a lookup it couldn't answer (credentials, network, rate
   * limit, server error, timeout) throws instead of reading as "not found".
   */
  async getReservationByIdOrThrow(
    hotel: HotelModel,
    reservationId: string,
    timeoutMs: number = 8 * 1000,
  ): Promise<CloudbedsGetReservationResponseData | null> {
    const { propertyID, apiToken, hotelId } = await resolveCloudbedsCredentials(
      hotel as unknown as Hotel,
    );
    const ctx = { apiToken, hotelId };
    const deadline = Date.now() + timeoutMs;
    // Set once a direct match is returned: the source lookup's timer can
    // still fire after that, but nothing is waiting on it any more.
    let foundDirectly = false;
    const onTimeout = (lookup: string) => () => {
      if (foundDirectly) return;
      logger.error(
        `getReservationByIdOrThrow: ${lookup} lookup timed out after ${timeoutMs}ms. ${JSON.stringify({ reservationId })}`,
      );
    };

    // Both start now; a null result is a timeout.
    let directError: unknown;
    const byIdPromise =
      withTimeoutWithFallback<CloudbedsGetReservationResponseData | null>(
        () =>
          this.client.getReservation(
            { propertyID, reservationID: reservationId },
            ctx,
          ),
        timeoutMs,
        null,
        onTimeout('direct'),
      ).catch((error: unknown) => {
        directError = error;
        return null;
      });
    let sourceError: unknown;
    const bySourcePromise = withTimeoutWithFallback<
      CloudbedsGetReservationResponseData[] | null
    >(
      () =>
        this.client.getReservationsBySource(
          {
            propertyID,
            sourceReservationId: reservationId,
            includeGuestsDetails: true,
          },
          ctx,
        ),
      timeoutMs,
      null,
      onTimeout('source'),
    ).catch((error: unknown) => {
      sourceError = error;
      return null;
    });

    const byId = await byIdPromise;
    if (byId) {
      foundDirectly = true;
      return byId;
    }

    const bySource = await bySourcePromise;
    const sourceMatch =
      bySource && this.findSourceMatch(bySource, reservationId, propertyID);
    if (sourceMatch) {
      const reservation =
        await withTimeoutWithFallback<CloudbedsGetReservationResponseData | null>(
          () =>
            this.client.getReservation(
              { propertyID, reservationID: sourceMatch.reservationID },
              ctx,
            ),
          Math.max(deadline - Date.now(), 0),
          null,
          onTimeout('source match'),
        );
      if (!reservation) {
        throw new CloudbedsAPIError(
          `getReservationByIdOrThrow: reading reservation ${sourceMatch.reservationID} ` +
            `(source id ${reservationId}) timed out`,
          504,
        );
      }
      return reservation;
    }

    if (this.isUnknownReservationError(directError) && bySource) {
      return null;
    }

    const failure = (error: unknown) =>
      error === undefined
        ? `timed out after ${timeoutMs}ms`
        : error instanceof Error
          ? error.message
          : String(error);
    throw new CloudbedsAPIError(
      `getReservationByIdOrThrow: could not look up reservation ${reservationId} ` +
        `(direct: ${failure(directError)}; ` +
        `source: ${bySource ? 'no match' : failure(sourceError)})`,
      502,
    );
  }

  /**
   * Adds a note to this hotel's Cloudbeds reservation `reservationId` and
   * returns the note's id. Throws when Cloudbeds refuses it or can't be asked.
   */
  async addReservationNote(
    hotel: HotelModel,
    reservationId: string,
    note: string,
  ): Promise<string> {
    const { propertyID, apiToken, hotelId } = await resolveCloudbedsCredentials(
      hotel as unknown as Hotel,
    );
    const { reservationNoteID } = await this.client.postReservationNote(
      { propertyID, reservationID: reservationId, reservationNote: note },
      { apiToken, hotelId },
    );
    return reservationNoteID;
  }

  /**
   * The reservation a source (OTA) id names among `getReservations` rows: a
   * row for this property whose `thirdPartyIdentifier` is the id, a live one
   * before a cancelled copy. Throws when more than one live reservation has it.
   */
  private findSourceMatch(
    rows: CloudbedsGetReservationResponseData[],
    sourceId: string,
    propertyID: string,
  ): CloudbedsGetReservationResponseData | null {
    const id = sourceId.trim().toLowerCase();
    const matches = rows.filter(
      (row) =>
        row.thirdPartyIdentifier?.trim().toLowerCase() === id &&
        (!row.propertyID || String(row.propertyID) === propertyID),
    );
    const live = new Map(
      matches
        .filter(
          (row) =>
            mapCloudbedsStatus(row.status) !== ReservationStatus.CANCELLED,
        )
        .map((row) => [row.reservationID, row]),
    );
    if (live.size > 1) {
      throw new CloudbedsAPIError(
        `getReservationByIdOrThrow: source id ${sourceId} matches ${live.size} live reservations`,
        409,
      );
    }
    return [...live.values()][0] ?? matches[0] ?? null;
  }

  /**
   * How `getReservation` answers an id Cloudbeds doesn't know: a
   * `success: false` envelope on HTTP 200, or a 400 or 404. Rate limits,
   * auth errors and timeouts are failed lookups, not unknown ids.
   */
  private isUnknownReservationError(error: unknown): boolean {
    return (
      error instanceof CloudbedsAPIError &&
      [200, 400, 404].includes(error.statusCode)
    );
  }

  /**
   * The reservations checking in on `checkInDate` (YYYY-MM-DD) whose main
   * guest has this last name, with guest details. Throws when Cloudbeds
   * can't be asked, so callers can fail closed.
   */
  async getArrivalsByLastNameOrThrow(
    hotel: HotelModel,
    lastName: string,
    checkInDate: string,
    timeoutMs: number = 8 * 1000,
  ): Promise<CloudbedsGetReservationResponseData[]> {
    const { propertyID, apiToken, hotelId } = await resolveCloudbedsCredentials(
      hotel as unknown as Hotel,
    );
    const arrivals = await withTimeoutWithFallback<
      CloudbedsGetReservationResponseData[] | null
    >(
      () =>
        this.client.getReservationsByGuestName(
          {
            propertyID,
            lastName,
            checkInFrom: checkInDate,
            checkInTo: checkInDate,
            includeGuestsDetails: true,
          },
          { apiToken, hotelId },
        ),
      timeoutMs,
      null,
    );
    if (!arrivals) {
      throw new CloudbedsAPIError(
        `getArrivalsByLastNameOrThrow: timed out after ${timeoutMs}ms`,
        504,
      );
    }
    return arrivals;
  }

  /**
   * Every reservation checking in from `checkInFrom` to `checkInTo`
   * (YYYY-MM-DD, both included), whatever its status, with guest details,
   * read page by page: 100 a page, up to 10 pages, the last page logged as a
   * warning when more remain. Each reservation once. Throws when Cloudbeds
   * can't be asked or the pages don't all arrive within `timeoutMs`, so
   * callers can fail closed.
   */
  async getArrivalsOrThrow(
    hotel: HotelModel,
    checkInFrom: string,
    checkInTo: string,
    timeoutMs: number = 8 * 1000,
  ): Promise<CloudbedsGetReservationResponseData[]> {
    return this.listReservationsOrThrow(
      hotel,
      { checkInFrom, checkInTo },
      timeoutMs,
      'getArrivalsOrThrow',
    );
  }

  /**
   * Every reservation staying on `date` (YYYY-MM-DD): checking in from
   * `checkInFrom` up to `date` and checking out on or after it, whatever its
   * status, with guest details, read page by page as
   * {@link getArrivalsOrThrow} reads arrivals. Throws when Cloudbeds can't be
   * asked or the pages don't all arrive within `timeoutMs`, so callers can
   * fail closed.
   */
  async getStaysOnDateOrThrow(
    hotel: HotelModel,
    checkInFrom: string,
    date: string,
    timeoutMs: number = 8 * 1000,
  ): Promise<CloudbedsGetReservationResponseData[]> {
    return this.listReservationsOrThrow(
      hotel,
      { checkInFrom, checkInTo: date, checkOutFrom: date },
      timeoutMs,
      'getStaysOnDateOrThrow',
    );
  }

  private async listReservationsOrThrow(
    hotel: HotelModel,
    dates: { checkInFrom: string; checkInTo: string; checkOutFrom?: string },
    timeoutMs: number,
    caller: string,
  ): Promise<CloudbedsGetReservationResponseData[]> {
    const { propertyID, apiToken, hotelId } = await resolveCloudbedsCredentials(
      hotel as unknown as Hotel,
    );
    const reservations = await withTimeoutWithFallback<
      CloudbedsGetReservationResponseData[] | null
    >(
      () =>
        this.readArrivalPages(
          { propertyID, ...dates },
          { apiToken, hotelId },
          caller,
        ),
      timeoutMs,
      null,
    );
    if (!reservations) {
      throw new CloudbedsAPIError(
        `${caller}: timed out after ${timeoutMs}ms`,
        504,
      );
    }
    return reservations;
  }

  private async readArrivalPages(
    query: {
      propertyID: string;
      checkInFrom: string;
      checkInTo: string;
      checkOutFrom?: string;
    },
    ctx: { apiToken: string; hotelId: string },
    caller: string,
  ): Promise<CloudbedsGetReservationResponseData[]> {
    return this.readReservationPages(
      (pageNumber) =>
        this.client.getReservationsByCheckInDate(
          {
            ...query,
            includeGuestsDetails: true,
            pageNumber,
            pageSize: ARRIVAL_PAGE_SIZE,
          },
          ctx,
        ),
      {
        hotelId: ctx.hotelId,
        checkInFrom: query.checkInFrom,
        checkInTo: query.checkInTo,
        checkOutFrom: query.checkOutFrom,
      },
      caller,
    );
  }

  /**
   * Reads `getReservations` pages ({@link ARRIVAL_PAGE_SIZE} a page, up to
   * {@link ARRIVAL_PAGES_MAX}), each reservation once; the last page is
   * logged as a warning when more remain.
   */
  private async readReservationPages(
    readPage: (pageNumber: number) => Promise<CloudbedsReservationsPage>,
    logContext: Record<string, unknown>,
    caller: string,
  ): Promise<CloudbedsGetReservationResponseData[]> {
    const reservations = new Map<string, CloudbedsGetReservationResponseData>();
    for (let pageNumber = 1; pageNumber <= ARRIVAL_PAGES_MAX; pageNumber++) {
      const page = await readPage(pageNumber);
      page.reservations.forEach((reservation) =>
        reservations.set(String(reservation.reservationID), reservation),
      );
      // A short page ends the list, unless Cloudbeds' total says more remain.
      const more =
        page.reservations.length >= ARRIVAL_PAGE_SIZE ||
        (page.total !== null &&
          page.reservations.length > 0 &&
          reservations.size < page.total);
      if (!more) return [...reservations.values()];
    }
    logger.warn(`${caller}: stopped before the last page`, {
      ...logContext,
      pages: ARRIVAL_PAGES_MAX,
      reservations: reservations.size,
    });
    return [...reservations.values()];
  }

  // ========== DOOR CODE ==========

  /**
   * Resolves the door lock code for a Cloudbeds reservation.
   *
   * Strategy (per Cloudbeds integrations guidance):
   * 1. **Door Lock API** — `GET /doorlock/v1/keys/{propertyId}?reservationId=…`
   *    Look for a completed `access_code` key and return its `keyCode`.
   * 2. **Custom field fallback** — `GET /getReservation` → read the custom
   *    field whose shortcode matches `door_lock_config.door_lock_custom_field`.
   *
   * Returns the code string when found, `null` otherwise.
   */
  async resolveDoorCode(
    hotel: Hotel,
    reservationId: string,
    doorLockCustomFieldShortcode?: string,
  ): Promise<string | null> {
    try {
      const credentials = await resolveCloudbedsCredentials(hotel);
      const { propertyID, apiToken, hotelId } = credentials;
      const ctx = { apiToken, hotelId };

      // Path 1: Door Lock API
      const doorLockCode = await this.resolveDoorCodeFromDoorLockApi(
        propertyID,
        reservationId,
        ctx,
      );
      if (doorLockCode) {
        logger.info(
          'CloudbedsReservationService.resolveDoorCode: found via Door Lock API',
          { hotelId, reservationId },
        );
        return doorLockCode;
      }

      // Path 2: Custom field fallback
      if (doorLockCustomFieldShortcode) {
        const customFieldCode = await this.resolveDoorCodeFromCustomField(
          propertyID,
          reservationId,
          doorLockCustomFieldShortcode,
          ctx,
        );
        if (customFieldCode) {
          logger.info(
            'CloudbedsReservationService.resolveDoorCode: found via custom field',
            {
              hotelId,
              reservationId,
              shortcode: doorLockCustomFieldShortcode,
            },
          );
          return customFieldCode;
        }
      }

      logger.warn(
        'CloudbedsReservationService.resolveDoorCode: no door code found',
        { hotelId, reservationId },
      );
      return null;
    } catch (error) {
      logger.error(
        'CloudbedsReservationService.resolveDoorCode: unexpected error',
        {
          hotelId: hotel.id,
          reservationId,
          error: (error as Error).message,
        },
      );
      return null;
    }
  }

  private async resolveDoorCodeFromDoorLockApi(
    propertyID: string,
    reservationId: string,
    ctx: { apiToken: string; hotelId: string },
  ): Promise<string | null> {
    try {
      const keys = await this.client.getDoorLockKeys(
        { propertyId: propertyID, reservationId },
        ctx,
      );

      const accessCodeKey = keys.find(
        (key) =>
          key.keyType === 'access_code' &&
          key.status === 'completed' &&
          key.keyCode,
      );

      return accessCodeKey?.keyCode ?? null;
    } catch (error) {
      logger.warn(
        'CloudbedsReservationService.resolveDoorCodeFromDoorLockApi: failed',
        {
          propertyID,
          reservationId,
          error: (error as Error).message,
        },
      );
      return null;
    }
  }

  private async resolveDoorCodeFromCustomField(
    propertyID: string,
    reservationId: string,
    shortcode: string,
    ctx: { apiToken: string; hotelId: string },
  ): Promise<string | null> {
    try {
      const reservation = await this.client.getReservation(
        { propertyID, reservationID: reservationId },
        ctx,
      );

      const customField = reservation.customFields?.find(
        (field) => field.shortcode === shortcode && field.isActive,
      );

      return customField?.customFieldValue ?? null;
    } catch (error) {
      logger.warn(
        'CloudbedsReservationService.resolveDoorCodeFromCustomField: failed',
        {
          propertyID,
          reservationId,
          shortcode,
          error: (error as Error).message,
        },
      );
      return null;
    }
  }
}

const cloudbedsReservationService = new CloudbedsReservationService(
  cloudbedsClient,
);
export default cloudbedsReservationService;
