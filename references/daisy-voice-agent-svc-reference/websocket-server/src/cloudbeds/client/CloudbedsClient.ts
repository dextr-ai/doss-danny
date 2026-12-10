/* global URLSearchParams */
/**
 * Cloudbeds API Client
 *
 * Low-level HTTP client for Cloudbeds PMS v1.3 API.
 *
 * Design notes:
 * - Cloudbeds tokens are per-property (`cbat_*`), so the token is injected
 *   on every call rather than baked into a singleton. The client itself is
 *   a singleton; callers pass `{ apiToken, propertyID }` per request.
 * - Read endpoints use standard query strings.
 * - Write endpoints use `application/x-www-form-urlencoded` bodies with
 *   bracket-notation nesting via `encodeForm`.
 * - All upstream failures are mapped to `CloudbedsAPIError`.
 */

import { AxiosInstance } from 'axios';
import config from '../../config';
import { createHttpClient } from '../../utils/httpClient';
import { KpiStat, KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import {
  CloudbedsAPIError,
  CloudbedsConfigurationError,
  CloudbedsReservationRefusedError,
} from '../errors';
import {
  CloudbedsApiEnvelope,
  CloudbedsAvailableRoomTypesRawResponseData,
  CloudbedsAvailableRoomTypesResponseData,
  CloudbedsCreateInvoiceRequest,
  CloudbedsDoorLockKey,
  CloudbedsDoorLockKeyQuery,
  CloudbedsDoorLockKeysResponse,
  CloudbedsFiscalDocument,
  CloudbedsGetGuestListQuery,
  CloudbedsGetItemsQuery,
  CloudbedsGetItemsResponseData,
  CloudbedsGetPaymentMethodsQuery,
  CloudbedsGetPaymentMethodsResponseData,
  CloudbedsGetRateQuery,
  CloudbedsGetRateResponseData,
  CloudbedsGetReservationQuery,
  CloudbedsGetReservationResponseData,
  CloudbedsGetReservationsByCheckInDateQuery,
  CloudbedsGetReservationsByCheckOutDateQuery,
  CloudbedsGetReservationsByGuestIdQuery,
  CloudbedsGetReservationsByGuestNameQuery,
  CloudbedsGetReservationsBySourceQuery,
  CloudbedsGetReservationsWithRateDetailsQuery,
  CloudbedsGetRoomsQuery,
  CloudbedsGetRoomTypesCatalogQuery,
  CloudbedsGetRoomTypesQuery,
  CloudbedsGetTaxesAndFeesQuery,
  CloudbedsGetTaxesAndFeesResponseData,
  CloudbedsGuestListEntry,
  CloudbedsPostChargeRawResponse,
  CloudbedsPostChargeRequest,
  CloudbedsPostChargeResponseData,
  CloudbedsPostCreditCardRawResponse,
  CloudbedsPostCreditCardRequest,
  CloudbedsPostCreditCardResponseData,
  CloudbedsPostItemRequest,
  CloudbedsPostItemResponseData,
  CloudbedsPostPaymentRawResponse,
  CloudbedsPostPaymentRequest,
  CloudbedsPostPaymentResponseData,
  CloudbedsPostReservationNoteRawResponse,
  CloudbedsPostReservationNoteRequest,
  CloudbedsPostReservationNoteResponseData,
  CloudbedsPostReservationRawResponse,
  CloudbedsPostReservationRequest,
  CloudbedsPostReservationResponseData,
  CloudbedsPostRoomAssignRequest,
  CloudbedsPutReservationRequest,
  CloudbedsPutReservationResponseData,
  CloudbedsReservationsPage,
  CloudbedsReservationWithRateDetails,
  CloudbedsRoomsResponseData,
  CloudbedsRoomType,
  CloudbedsRoomTypeRatePlan,
  CloudbedsRoomTypesCatalogResponseData,
} from '../types';
import { encodeForm } from '../utils/formEncode';
import {
  throwCloudbedsAxiosError,
  unwrapCloudbedsEnvelope,
} from './cloudbedsResponse';
import {
  fetchGuestList,
  maskGuestListParams,
  summarizeGuestListBody,
} from './fetchGuestList';
import { fetchReservationsWithRateDetails } from './fetchReservationsWithRateDetails';
import {
  cloudbedsApiOrigin,
  CloudbedsFiscalCallContext,
  CloudbedsFiscalRequestOptions,
  createReservationInvoice,
  emailFiscalDocument,
  fetchReservationFiscalDocuments,
  fetchReservationSourceId,
  summarizeFiscalApiBody,
} from './fiscalDocuments';
import { postRoomAssign } from './postRoomAssign';
import { summarizeReservationBody } from './reservationLog';

interface CloudbedsCallContext {
  apiToken: string;
  /** Optional hotel id for logging, redacted from the token in httpClient. */
  hotelId?: string;
}

type AvailableRoomTypeRawRoom =
  CloudbedsAvailableRoomTypesRawResponseData[number]['propertyRooms'][number];

/** A `getAvailableRoomTypes` room with its `propertyID` and numeric fields normalised; still one per rate plan. */
type AvailableRoomTypeRow = CloudbedsRoomType &
  Omit<AvailableRoomTypeRawRoom, keyof CloudbedsRoomType>;

export class CloudbedsClient {
  private axiosInstance: AxiosInstance;
  private doorLockAxiosInstance: AxiosInstance;
  private guestListAxiosInstance: AxiosInstance;
  private reservationAxiosInstance: AxiosInstance;
  private fiscalAxiosInstance: AxiosInstance;

  constructor() {
    this.axiosInstance = createHttpClient('cloudbeds', {
      baseURL: config.CLOUDBEDS_BASE_URL,
      timeout: config.API_TIMEOUT,
    });
    this.doorLockAxiosInstance = createHttpClient('cloudbeds-doorlock', {
      baseURL: config.CLOUDBEDS_DOORLOCK_API_BASE_URL,
      timeout: config.API_TIMEOUT,
    });
    this.guestListAxiosInstance = createHttpClient('cloudbeds', {
      baseURL: config.CLOUDBEDS_BASE_URL,
      timeout: config.API_TIMEOUT,
      redactParams: maskGuestListParams,
      redactBody: summarizeGuestListBody,
    });
    this.reservationAxiosInstance = createHttpClient('cloudbeds', {
      baseURL: config.CLOUDBEDS_BASE_URL,
      timeout: config.API_TIMEOUT,
      redactBody: summarizeReservationBody,
    });
    // The fiscal-document and accounting APIs sit on the host's root, not under /api/v1.3.
    this.fiscalAxiosInstance = createHttpClient('cloudbeds', {
      baseURL: cloudbedsApiOrigin(config.CLOUDBEDS_BASE_URL),
      timeout: config.API_TIMEOUT,
      redactBody: summarizeFiscalApiBody,
    });
  }

  /** The fiscal-document instance; throws when `CLOUDBEDS_BASE_URL` gives it no host. */
  private fiscalHttp(): AxiosInstance {
    if (!this.fiscalAxiosInstance.defaults.baseURL) {
      throw new CloudbedsConfigurationError(
        'CLOUDBEDS_BASE_URL is not a URL, so the Cloudbeds fiscal-document API has no host',
      );
    }
    return this.fiscalAxiosInstance;
  }

  private authHeaders(apiToken: string): Record<string, string> {
    return {
      Authorization: `Bearer ${apiToken}`,
    };
  }

  private formHeaders(apiToken: string): Record<string, string> {
    return {
      ...this.authHeaders(apiToken),
      'Content-Type': 'application/x-www-form-urlencoded',
    };
  }

  private emitKpi(
    stat: KpiStatValue,
    hotelId?: string,
    contextId?: string,
  ): void {
    logKpi({
      stat,
      value: 1,
      contextName: 'cloudbedsClient',
      clientId: hotelId,
      contextId,
    });
  }

  private emitKpiError(
    stat: KpiStatValue,
    hotelId?: string,
    contextId?: string,
  ): void {
    logKpi({
      stat,
      value: 1,
      contextName: 'cloudbedsClient',
      clientId: hotelId,
      contextId,
    });
  }

  private unwrap<T>(
    envelope: CloudbedsApiEnvelope<T> | undefined,
    endpoint: string,
    status: number,
  ): T {
    return unwrapCloudbedsEnvelope(envelope, endpoint, status);
  }

  private wrapAxiosError(error: unknown, endpoint: string): never {
    return throwCloudbedsAxiosError(error, endpoint);
  }

  async getRooms(
    query: CloudbedsGetRoomsQuery,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsRoomsResponseData> {
    try {
      logger.info('Cloudbeds getRooms', {
        propertyIDs: query.propertyIDs,
        hotelId: ctx.hotelId,
      });
      const response = await this.axiosInstance.get<
        CloudbedsApiEnvelope<CloudbedsRoomsResponseData>
      >('/getRooms', {
        params: query,
        headers: this.authHeaders(ctx.apiToken),
      });
      const data = this.unwrap(response.data, 'getRooms', response.status);
      this.emitKpi(KpiStat.CloudbedsApiGetRooms, ctx.hotelId);
      return data;
    } catch (error) {
      this.emitKpiError(KpiStat.CloudbedsApiGetRoomsError, ctx.hotelId);
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'getRooms');
    }
  }

  /**
   * Returns all room type definitions for a property without availability
   * filtering — no dates or occupancy required.
   */
  async getRoomTypesCatalog(
    query: CloudbedsGetRoomTypesCatalogQuery,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsRoomTypesCatalogResponseData> {
    try {
      logger.info('Cloudbeds getRoomTypes (catalog)', {
        propertyIDs: query.propertyIDs,
        hotelId: ctx.hotelId,
      });
      const response = await this.axiosInstance.get<
        CloudbedsApiEnvelope<CloudbedsRoomTypesCatalogResponseData>
      >('/getRoomTypes', {
        params: query,
        headers: this.authHeaders(ctx.apiToken),
      });
      const data = this.unwrap(response.data, 'getRoomTypes', response.status);
      this.emitKpi(KpiStat.CloudbedsApiGetRoomTypesCatalog, ctx.hotelId);
      return data;
    } catch (error) {
      this.emitKpiError(
        KpiStat.CloudbedsApiGetRoomTypesCatalogError,
        ctx.hotelId,
      );
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'getRoomTypes');
    }
  }

  async getRoomTypes(
    query: CloudbedsGetRoomTypesQuery,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsRoomTypesCatalogResponseData> {
    try {
      logger.info('Cloudbeds getRoomTypes', {
        propertyIDs: query.propertyIDs,
        startDate: query.startDate,
        endDate: query.endDate,
        adults: query.adults,
        children: query.children,
        hotelId: ctx.hotelId,
      });
      const response = await this.axiosInstance.get<
        CloudbedsApiEnvelope<CloudbedsRoomTypesCatalogResponseData>
      >('/getRoomTypes', {
        params: query,
        headers: this.authHeaders(ctx.apiToken),
      });
      const data = this.unwrap(response.data, 'getRoomTypes', response.status);
      this.emitKpi(KpiStat.CloudbedsApiGetRoomTypes, ctx.hotelId);
      return data;
    } catch (error) {
      this.emitKpiError(KpiStat.CloudbedsApiGetRoomTypesError, ctx.hotelId);
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'getRoomTypes');
    }
  }

  /**
   * `GET /getAvailableRoomTypes` — same query params as `getRoomTypes`, but
   * Cloudbeds support recommends it as a workaround for a bug where
   * `getRoomTypes` intermittently errors for same-day check-ins.
   *
   * Unlike `getRoomTypes`, the wire payload is nested per property
   * (`propertyRooms`), with some numeric fields sent as strings, and lists
   * each room type once per rate plan (duplicating `roomTypeID`). `getRate`
   * takes no rate plan selector and always resolves to the plan named
   * `"default"`, so this keeps only that entry per room type — this
   * flattens and filters it into the same one-entry-per-room-type shape
   * `getRoomTypes`/the catalog endpoint return, so callers don't need to
   * care which endpoint served the data.
   */
  async getAvailableRoomTypes(
    query: CloudbedsGetRoomTypesQuery,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsAvailableRoomTypesResponseData> {
    const entries = await this.fetchAvailableRoomTypes(query, ctx);
    const flattened: CloudbedsAvailableRoomTypesResponseData = entries.flatMap(
      (rooms) => {
        // getRate takes no rate plan selector, so it always resolves to
        // the plan named "default" — other rate plans' entries for the
        // same room type would carry pricing/availability getRate never
        // actually reflects. Fall back to the unfiltered list if a
        // property has no plan literally named "default", rather than
        // silently dropping every room for it.
        const defaultPlanRooms = rooms.filter(
          (room) => room.ratePlanNamePublic === 'default',
        );
        return defaultPlanRooms.length > 0 ? defaultPlanRooms : rooms;
      },
    );
    // Defensive: dedupe any remaining same-room-type entries (e.g. more
    // than one plan happens to be named "default") — arbitrary pick,
    // since at that point they're indistinguishable from what getRate
    // would resolve to.
    return Array.from(
      new Map(
        flattened.map((room) => [
          `${room.propertyID}:${room.roomTypeID}`,
          room,
        ]),
      ).values(),
    );
  }

  /**
   * `getAvailableRoomTypes` with `detailedRates=true`, keeping every rate plan
   * row (one per room type per public plan) with its `roomRateID` and nightly
   * rates, for hotels that quote their public rate plans
   * (`rate_code_config.public_rate_plans`). Unlike
   * {@link getAvailableRoomTypes} nothing is filtered or deduplicated, so a
   * room type's `roomsAvailable` repeats on each of its plan rows and must not
   * be summed. Rows without a `roomRateID` can't be booked on a plan and are
   * dropped. With `promoCode`, Cloudbeds returns only that code's plan rows,
   * which are tagged with the code.
   */
  async getAvailableRoomTypesWithRatePlans(
    query: CloudbedsGetRoomTypesQuery,
    ctx: CloudbedsCallContext,
    promoCode?: string,
  ): Promise<CloudbedsRoomTypeRatePlan[]> {
    const entries = await this.fetchAvailableRoomTypes(query, ctx, {
      detailedRates: 'true',
      ...(promoCode && { promoCode }),
    });
    return entries.flat().flatMap((room): CloudbedsRoomTypeRatePlan[] => {
      if (!room.roomRateID) return [];
      return [
        {
          ...room,
          roomTypeID: String(room.roomTypeID),
          roomRateID: String(room.roomRateID),
          ratePlanNamePublic: String(room.ratePlanNamePublic ?? ''),
          roomRateDetailed: (room.roomRateDetailed ?? []).map((night) => ({
            date: String(night.date),
            rate: Number(night.rate),
          })),
          ...(promoCode && { promoCode }),
        },
      ];
    });
  }

  /**
   * `GET /getAvailableRoomTypes`, as one list per entry of the response: a
   * property's rooms (one per room type per rate plan) with the property's
   * `propertyID` and the numeric fields coerced, or the single room of an
   * already-flat entry.
   */
  private async fetchAvailableRoomTypes(
    query: CloudbedsGetRoomTypesQuery,
    ctx: CloudbedsCallContext,
    ratePlanParams: { detailedRates?: 'true'; promoCode?: string } = {},
  ): Promise<AvailableRoomTypeRow[][]> {
    try {
      logger.info('Cloudbeds getAvailableRoomTypes', {
        propertyIDs: query.propertyIDs,
        startDate: query.startDate,
        endDate: query.endDate,
        adults: query.adults,
        children: query.children,
        ...ratePlanParams,
        hotelId: ctx.hotelId,
      });
      const response = await this.axiosInstance.get<
        CloudbedsApiEnvelope<
          CloudbedsAvailableRoomTypesRawResponseData | CloudbedsRoomType[]
        >
      >('/getAvailableRoomTypes', {
        params: { ...query, ...ratePlanParams },
        headers: this.authHeaders(ctx.apiToken),
      });
      const data = this.unwrap(
        response.data,
        'getAvailableRoomTypes',
        response.status,
      );
      // Cloudbeds sends these as strings in the nested payload but the
      // CloudbedsRoomType contract (and downstream consumers) expect numbers.
      const toNumber = (value: number | string | undefined) =>
        value === undefined ? undefined : Number(value);
      const normalizeRoom = (
        room: AvailableRoomTypeRawRoom,
        propertyID: string,
      ): AvailableRoomTypeRow => ({
        ...room,
        propertyID,
        roomsAvailable: Number(room.roomsAvailable),
        maxGuests: toNumber(room.maxGuests),
        adultsIncluded: toNumber(room.adultsIncluded),
        childrenIncluded: toNumber(room.childrenIncluded),
        infantsIncluded: toNumber(room.infantsIncluded),
      });
      const entries = data.map((entry): AvailableRoomTypeRow[] =>
        'propertyRooms' in entry
          ? (entry.propertyRooms ?? []).map((room) =>
              normalizeRoom(room, entry.propertyID),
            )
          : [{ ...entry, roomsAvailable: Number(entry.roomsAvailable) }],
      );
      this.emitKpi(KpiStat.CloudbedsApiGetAvailableRoomTypes, ctx.hotelId);
      return entries;
    } catch (error) {
      this.emitKpiError(
        KpiStat.CloudbedsApiGetAvailableRoomTypesError,
        ctx.hotelId,
      );
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'getAvailableRoomTypes');
    }
  }

  async getRate(
    query: CloudbedsGetRateQuery,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsGetRateResponseData> {
    try {
      logger.info('Cloudbeds getRate', {
        propertyID: query.propertyID,
        roomTypeID: query.roomTypeID,
        startDate: query.startDate,
        endDate: query.endDate,
        adults: query.adults,
        children: query.children,
        hotelId: ctx.hotelId,
      });
      const response = await this.axiosInstance.get<
        CloudbedsApiEnvelope<CloudbedsGetRateResponseData>
      >('/getRate', {
        // `detailedRates` needs to go across as a string "true" to match
        // Cloudbeds' URL parser.
        params: {
          ...query,
          detailedRates: query.detailedRates ? 'true' : 'false',
        },
        headers: this.authHeaders(ctx.apiToken),
      });
      const data = this.unwrap(response.data, 'getRate', response.status);
      this.emitKpi(KpiStat.CloudbedsApiGetRate, ctx.hotelId);
      return data;
    } catch (error) {
      this.emitKpiError(KpiStat.CloudbedsApiGetRateError, ctx.hotelId);
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'getRate');
    }
  }

  async postReservation(
    payload: CloudbedsPostReservationRequest,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsPostReservationResponseData> {
    try {
      logger.info('Cloudbeds postReservation', {
        propertyID: payload.propertyID,
        startDate: payload.startDate,
        endDate: payload.endDate,
        paymentMethod: payload.paymentMethod,
        hotelId: ctx.hotelId,
      });
      const body = encodeForm(payload as unknown as Record<string, unknown>);
      // postReservation returns a flat envelope — reservation fields sit
      // alongside `success`/`message` at the top level, not nested under `data`.
      const response =
        await this.axiosInstance.post<CloudbedsPostReservationRawResponse>(
          '/postReservation',
          body,
          { headers: this.formHeaders(ctx.apiToken) },
        );
      const raw = response.data;
      if (!raw || !raw.success) {
        const message =
          (raw as { message?: string })?.message ||
          'Cloudbeds postReservation reported failure';
        // Only an explicit success:false is a refusal; anything else may have created the reservation.
        const explicitRefusal =
          typeof raw === 'object' &&
          raw !== null &&
          (raw as { success?: unknown }).success === false;
        throw explicitRefusal
          ? new CloudbedsReservationRefusedError(message, response.status)
          : new CloudbedsAPIError(message, response.status);
      }
      // Strip the envelope fields before returning the typed payload.
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const {
        success: _success,
        message: _message,
        ...data
      } = raw as CloudbedsPostReservationRawResponse & Record<string, unknown>;
      const responseData = data as CloudbedsPostReservationResponseData;
      this.emitKpi(
        KpiStat.CloudbedsApiPostReservation,
        ctx.hotelId,
        responseData.reservationID,
      );
      return responseData;
    } catch (error) {
      this.emitKpiError(KpiStat.CloudbedsApiPostReservationError, ctx.hotelId);
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'postReservation');
    }
  }

  /** {@link postRoomAssign}: assigns or moves a reservation's room (scope write:room). */
  postRoomAssign(
    payload: CloudbedsPostRoomAssignRequest,
    ctx: CloudbedsCallContext,
  ): Promise<void> {
    return postRoomAssign(this.axiosInstance, payload, ctx);
  }

  async putReservation(
    payload: CloudbedsPutReservationRequest,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsPutReservationResponseData> {
    try {
      logger.info('Cloudbeds putReservation', {
        propertyID: payload.propertyID,
        reservationID: payload.reservationID,
        status: payload.status,
        hotelId: ctx.hotelId,
      });
      const body = encodeForm(payload as unknown as Record<string, unknown>);
      const response = await this.axiosInstance.put<
        CloudbedsApiEnvelope<CloudbedsPutReservationResponseData>
      >('/putReservation', body, { headers: this.formHeaders(ctx.apiToken) });
      const data = this.unwrap(
        response.data,
        'putReservation',
        response.status,
      );
      this.emitKpi(
        KpiStat.CloudbedsApiPutReservation,
        ctx.hotelId,
        payload.reservationID,
      );
      return data;
    } catch (error) {
      this.emitKpiError(
        KpiStat.CloudbedsApiPutReservationError,
        ctx.hotelId,
        payload.reservationID,
      );
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'putReservation');
    }
  }

  /**
   * Gets all the taxes and fees the hotel has created
   * https://developers.cloudbeds.com/reference/get_gettaxesandfees-2
   * Even if no fees are returned, call the getItems endpoint to get other addons such as pet fees.
   */
  async getTaxesAndFees(
    query: CloudbedsGetTaxesAndFeesQuery,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsGetTaxesAndFeesResponseData> {
    try {
      logger.info('Cloudbeds getTaxesAndFees', {
        propertyID: query.propertyID,
        availableFor: query.availableFor,
        hotelId: ctx.hotelId,
      });
      const response = await this.axiosInstance.get<
        CloudbedsApiEnvelope<CloudbedsGetTaxesAndFeesResponseData>
      >('/getTaxesAndFees', {
        params: query,
        headers: this.authHeaders(ctx.apiToken),
      });
      const data = this.unwrap(
        response.data,
        'getTaxesAndFees',
        response.status,
      );
      this.emitKpi(KpiStat.CloudbedsApiGetTaxesAndFees, ctx.hotelId);
      return data;
    } catch (error) {
      this.emitKpiError(KpiStat.CloudbedsApiGetTaxesAndFeesError, ctx.hotelId);
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'getTaxesAndFees');
    }
  }

  /**
   * Gets all the items (addons) and their prices the hotel has created
   * https://developers.cloudbeds.com/reference/get_getitems-2
   */
  async getItems(
    query: CloudbedsGetItemsQuery,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsGetItemsResponseData> {
    try {
      logger.info('Cloudbeds getItems', {
        propertyID: query.propertyID,
        hotelId: ctx.hotelId,
      });
      const response = await this.axiosInstance.get<
        CloudbedsApiEnvelope<CloudbedsGetItemsResponseData>
      >('/getItems', {
        params: query,
        headers: this.authHeaders(ctx.apiToken),
      });
      const data = this.unwrap(response.data, 'getItems', response.status);
      this.emitKpi(KpiStat.CloudbedsApiGetItems, ctx.hotelId);
      return data;
    } catch (error) {
      this.emitKpiError(KpiStat.CloudbedsApiGetItemsError, ctx.hotelId);
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'getItems');
    }
  }

  /**
   * Links an item (product/service) to a reservation.
   * https://developers.cloudbeds.com/reference/post_postitem-2
   */
  async postItem(
    payload: CloudbedsPostItemRequest,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsPostItemResponseData> {
    try {
      logger.info('Cloudbeds postItem', {
        propertyID: payload.propertyID,
        reservationID: payload.reservationID,
        itemID: payload.itemID,
        itemQuantity: payload.itemQuantity,
        hotelId: ctx.hotelId,
      });
      const body = encodeForm(payload as unknown as Record<string, unknown>);
      const response = await this.axiosInstance.post<
        CloudbedsApiEnvelope<CloudbedsPostItemResponseData>
      >('/postItem', body, { headers: this.formHeaders(ctx.apiToken) });
      const data = this.unwrap(response.data, 'postItem', response.status);
      this.emitKpi(
        KpiStat.CloudbedsApiPostItem,
        ctx.hotelId,
        payload.reservationID,
      );
      return data;
    } catch (error) {
      this.emitKpiError(
        KpiStat.CloudbedsApiPostItemError,
        ctx.hotelId,
        payload.reservationID,
      );
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'postItem');
    }
  }

  /**
   * Returns the payment methods and card types accepted by a property.
   * Used to map a Stripe card brand to the correct Cloudbeds `cardCode`
   * before calling `postPayment`.
   * https://developers.cloudbeds.com/reference/get_getpaymentmethods
   */
  async getPaymentMethods(
    query: CloudbedsGetPaymentMethodsQuery,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsGetPaymentMethodsResponseData> {
    try {
      logger.info('Cloudbeds getPaymentMethods', {
        propertyID: query.propertyID,
        hotelId: ctx.hotelId,
      });
      const response = await this.axiosInstance.get<
        CloudbedsApiEnvelope<CloudbedsGetPaymentMethodsResponseData>
      >('/getPaymentMethods', {
        params: query,
        headers: this.authHeaders(ctx.apiToken),
      });
      const data = this.unwrap(
        response.data,
        'getPaymentMethods',
        response.status,
      );
      this.emitKpi(KpiStat.CloudbedsApiGetPaymentMethods, ctx.hotelId);
      return data;
    } catch (error) {
      this.emitKpiError(
        KpiStat.CloudbedsApiGetPaymentMethodsError,
        ctx.hotelId,
      );
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'getPaymentMethods');
    }
  }

  /**
   * Adds a note to a reservation.
   * https://developers.cloudbeds.com/reference/post_postreservationnote-2
   */
  async postReservationNote(
    payload: CloudbedsPostReservationNoteRequest,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsPostReservationNoteResponseData> {
    try {
      logger.info('Cloudbeds postReservationNote', {
        propertyID: payload.propertyID,
        reservationID: payload.reservationID,
        hotelId: ctx.hotelId,
      });
      // A URLSearchParams body, unlike a string, isn't written out by the
      // shared HTTP client's request log: a note can hold a guest's phone
      // number or email address.
      const body = new URLSearchParams(
        encodeForm(payload as unknown as Record<string, unknown>),
      );
      const response =
        await this.axiosInstance.post<CloudbedsPostReservationNoteRawResponse>(
          '/postReservationNote',
          body,
          { headers: this.formHeaders(ctx.apiToken) },
        );
      const raw = response.data;
      if (!raw || !raw.success) {
        throw new CloudbedsAPIError(
          (raw as { message?: string })?.message ||
            'Cloudbeds postReservationNote reported failure',
          response.status,
        );
      }
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const {
        success: _success,
        message: _message,
        ...data
      } = raw as CloudbedsPostReservationNoteRawResponse &
        Record<string, unknown>;
      this.emitKpi(
        KpiStat.CloudbedsApiPostReservationNote,
        ctx.hotelId,
        payload.reservationID,
      );
      return data as CloudbedsPostReservationNoteResponseData;
    } catch (error) {
      this.emitKpiError(
        KpiStat.CloudbedsApiPostReservationNoteError,
        ctx.hotelId,
        payload.reservationID,
      );
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'postReservationNote');
    }
  }

  /**
   * Returns reservation details for a Cloudbeds reservation id.
   * https://developers.cloudbeds.com/reference/get_getreservation-2
   */
  async getReservation(
    query: CloudbedsGetReservationQuery,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsGetReservationResponseData> {
    try {
      logger.info('Cloudbeds getReservation', {
        propertyID: query.propertyID,
        reservationID: query.reservationID,
        hotelId: ctx.hotelId,
      });
      // Its own instance: the HTTP log keeps the room assignment, not the guests.
      const response = await this.reservationAxiosInstance.get<
        CloudbedsApiEnvelope<CloudbedsGetReservationResponseData>
      >('/getReservation', {
        params: query,
        headers: this.authHeaders(ctx.apiToken),
      });
      const data = this.unwrap(
        response.data,
        'getReservation',
        response.status,
      );
      this.emitKpi(
        KpiStat.CloudbedsApiGetReservation,
        ctx.hotelId,
        query.reservationID,
      );
      return data;
    } catch (error) {
      this.emitKpiError(
        KpiStat.CloudbedsApiGetReservationError,
        ctx.hotelId,
        query.reservationID,
      );
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'getReservation');
    }
  }

  /** {@link fetchReservationsWithRateDetails} on this client's HTTP instance. */
  getReservationsWithRateDetails(
    query: CloudbedsGetReservationsWithRateDetailsQuery,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsReservationWithRateDetails[]> {
    return fetchReservationsWithRateDetails(this.axiosInstance, query, ctx);
  }

  /** {@link fetchReservationFiscalDocuments} on the fiscal-document instance, whose HTTP log keeps ids and statuses only. */
  async getReservationFiscalDocuments(
    reservationId: string,
    ctx: CloudbedsFiscalCallContext,
    options?: CloudbedsFiscalRequestOptions,
  ): Promise<CloudbedsFiscalDocument[]> {
    return fetchReservationFiscalDocuments(
      this.fiscalHttp(),
      reservationId,
      ctx,
      options,
    );
  }

  /** {@link emailFiscalDocument} on the fiscal-document instance, whose HTTP log masks the addresses. */
  async emailFiscalDocument(
    documentId: string,
    emails: string[],
    ctx: CloudbedsFiscalCallContext,
    options?: CloudbedsFiscalRequestOptions,
  ): Promise<void> {
    return emailFiscalDocument(
      this.fiscalHttp(),
      documentId,
      emails,
      ctx,
      options,
    );
  }

  /** {@link fetchReservationSourceId}: Cloudbeds' internal id of the reservation, from its transactions. */
  async getReservationSourceId(
    reservationId: string,
    ctx: CloudbedsFiscalCallContext,
    options?: CloudbedsFiscalRequestOptions,
  ): Promise<number | null> {
    return fetchReservationSourceId(
      this.fiscalHttp(),
      reservationId,
      ctx,
      options,
    );
  }

  /** {@link createReservationInvoice} on the fiscal-document instance. Never retried. */
  async createReservationInvoice(
    request: CloudbedsCreateInvoiceRequest,
    ctx: CloudbedsFiscalCallContext,
    options?: CloudbedsFiscalRequestOptions,
  ): Promise<CloudbedsFiscalDocument> {
    return createReservationInvoice(this.fiscalHttp(), request, ctx, options);
  }

  /** {@link fetchGuestList} on the guest-list instance, whose HTTP log masks the phone and the guests. */
  getGuestList(
    query: CloudbedsGetGuestListQuery,
    ctx: CloudbedsCallContext,
    options: { timeoutMs?: number } = {},
  ): Promise<CloudbedsGuestListEntry[]> {
    return fetchGuestList(this.guestListAxiosInstance, query, ctx, options);
  }

  /**
   * Searches reservations by OTA/third-party source reservation ID.
   */
  async getReservationsBySource(
    query: CloudbedsGetReservationsBySourceQuery,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsGetReservationResponseData[]> {
    try {
      logger.info('Cloudbeds getReservationsBySource', {
        propertyID: query.propertyID,
        sourceReservationId: query.sourceReservationId,
        hotelId: ctx.hotelId,
      });
      const response = await this.axiosInstance.get<
        CloudbedsApiEnvelope<CloudbedsGetReservationResponseData[]>
      >('/getReservations', {
        params: query,
        headers: this.authHeaders(ctx.apiToken),
      });
      const data = this.unwrap(
        response.data,
        'getReservationsBySource',
        response.status,
      );
      this.emitKpi(
        KpiStat.CloudbedsApiGetReservationsBySource,
        ctx.hotelId,
        query.sourceReservationId,
      );
      return data;
    } catch (error) {
      this.emitKpiError(
        KpiStat.CloudbedsApiGetReservationsBySourceError,
        ctx.hotelId,
        query.sourceReservationId,
      );
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'getReservationsBySource');
    }
  }

  /**
   * Searches reservations by primary guest first and/or last name.
   * https://developers.cloudbeds.com/reference/get_getreservations-2
   */
  async getReservationsByGuestName(
    query: CloudbedsGetReservationsByGuestNameQuery,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsGetReservationResponseData[]> {
    if (!query.firstName && !query.lastName) {
      throw new Error(
        'getReservationsByGuestName: at least one of firstName or lastName is required',
      );
    }
    try {
      logger.info('Cloudbeds getReservationsByGuestName', {
        propertyID: query.propertyID,
        firstName: query.firstName,
        lastName: query.lastName,
        hotelId: ctx.hotelId,
      });
      const response = await this.axiosInstance.get<
        CloudbedsApiEnvelope<CloudbedsGetReservationResponseData[]>
      >('/getReservations', {
        params: query,
        headers: this.authHeaders(ctx.apiToken),
      });
      const data = this.unwrap(
        response.data,
        'getReservationsByGuestName',
        response.status,
      );
      this.emitKpi(KpiStat.CloudbedsApiGetReservationsByGuestName, ctx.hotelId);
      return data;
    } catch (error) {
      this.emitKpiError(
        KpiStat.CloudbedsApiGetReservationsByGuestNameError,
        ctx.hotelId,
      );
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'getReservationsByGuestName');
    }
  }

  /**
   * The first page of a guest profile's reservations, with their rooms, for
   * the loyal-guest stay count (one profile can hold several stays).
   * https://developers.cloudbeds.com/reference/get_getreservations-2
   */
  async getReservationsByGuestId(
    query: CloudbedsGetReservationsByGuestIdQuery,
    ctx: CloudbedsCallContext,
    options: { timeoutMs?: number } = {},
  ): Promise<CloudbedsGetReservationResponseData[]> {
    try {
      logger.info('Cloudbeds getReservationsByGuestId', {
        propertyID: query.propertyID,
        hotelId: ctx.hotelId,
      });
      // The guest-list instance: its HTTP log keeps only the answer's counts,
      // never the reservations' guest names, emails or phones.
      const response = await this.guestListAxiosInstance.get<
        CloudbedsApiEnvelope<CloudbedsGetReservationResponseData[]>
      >('/getReservations', {
        params: query,
        headers: this.authHeaders(ctx.apiToken),
        ...(options.timeoutMs !== undefined && { timeout: options.timeoutMs }),
      });
      const reservations = this.unwrap(
        response.data,
        'getReservationsByGuestId',
        response.status,
      );
      if (!Array.isArray(reservations)) {
        throw new CloudbedsAPIError(
          'Cloudbeds getReservationsByGuestId returned no reservation list',
          response.status,
        );
      }
      this.emitKpi(KpiStat.CloudbedsApiGetReservationsByGuestId, ctx.hotelId);
      return reservations;
    } catch (error) {
      this.emitKpiError(
        KpiStat.CloudbedsApiGetReservationsByGuestIdError,
        ctx.hotelId,
      );
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'getReservationsByGuestId');
    }
  }

  /**
   * One page of the reservations checking in between two dates, whatever
   * their guest's name, with the total Cloudbeds counts across pages.
   * https://developers.cloudbeds.com/reference/get_getreservations-2
   */
  async getReservationsByCheckInDate(
    query: CloudbedsGetReservationsByCheckInDateQuery,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsReservationsPage> {
    try {
      logger.info('Cloudbeds getReservationsByCheckInDate', {
        propertyID: query.propertyID,
        checkInFrom: query.checkInFrom,
        checkInTo: query.checkInTo,
        checkOutFrom: query.checkOutFrom,
        pageNumber: query.pageNumber,
        hotelId: ctx.hotelId,
      });
      const response = await this.axiosInstance.get<
        CloudbedsApiEnvelope<CloudbedsGetReservationResponseData[]>
      >('/getReservations', {
        params: query,
        headers: this.authHeaders(ctx.apiToken),
      });
      const reservations = this.unwrap(
        response.data,
        'getReservationsByCheckInDate',
        response.status,
      );
      if (!Array.isArray(reservations)) {
        throw new CloudbedsAPIError(
          'Cloudbeds getReservationsByCheckInDate returned no reservation list',
          response.status,
        );
      }
      this.emitKpi(
        KpiStat.CloudbedsApiGetReservationsByCheckInDate,
        ctx.hotelId,
      );
      const { total } = response.data;
      return {
        reservations,
        total:
          typeof total === 'number' && Number.isInteger(total) && total >= 0
            ? total
            : null,
      };
    } catch (error) {
      this.emitKpiError(
        KpiStat.CloudbedsApiGetReservationsByCheckInDateError,
        ctx.hotelId,
      );
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'getReservationsByCheckInDate');
    }
  }

  /**
   * One page of the reservations checking out between two dates, whatever
   * their guest's name, with the total Cloudbeds counts across pages.
   * https://developers.cloudbeds.com/reference/get_getreservations-2
   */
  async getReservationsByCheckOutDate(
    query: CloudbedsGetReservationsByCheckOutDateQuery,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsReservationsPage> {
    try {
      logger.info('Cloudbeds getReservationsByCheckOutDate', {
        propertyID: query.propertyID,
        checkOutFrom: query.checkOutFrom,
        checkOutTo: query.checkOutTo,
        pageNumber: query.pageNumber,
        hotelId: ctx.hotelId,
      });
      const response = await this.axiosInstance.get<
        CloudbedsApiEnvelope<CloudbedsGetReservationResponseData[]>
      >('/getReservations', {
        params: query,
        headers: this.authHeaders(ctx.apiToken),
      });
      const reservations = this.unwrap(
        response.data,
        'getReservationsByCheckOutDate',
        response.status,
      );
      if (!Array.isArray(reservations)) {
        throw new CloudbedsAPIError(
          'Cloudbeds getReservationsByCheckOutDate returned no reservation list',
          response.status,
        );
      }
      this.emitKpi(
        KpiStat.CloudbedsApiGetReservationsByCheckOutDate,
        ctx.hotelId,
      );
      const { total } = response.data;
      return {
        reservations,
        total:
          typeof total === 'number' && Number.isInteger(total) && total >= 0
            ? total
            : null,
      };
    } catch (error) {
      this.emitKpiError(
        KpiStat.CloudbedsApiGetReservationsByCheckOutDateError,
        ctx.hotelId,
      );
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'getReservationsByCheckOutDate');
    }
  }

  async postPayment(
    payload: CloudbedsPostPaymentRequest,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsPostPaymentResponseData> {
    try {
      logger.info('Cloudbeds postPayment', {
        propertyID: payload.propertyID,
        reservationID: payload.reservationID,
        type: payload.type,
        amount: payload.amount,
        hotelId: ctx.hotelId,
      });
      const body = encodeForm(payload as unknown as Record<string, unknown>);
      // postPayment returns a flat envelope — payload fields sit alongside
      // `success`/`message` at the top level, not nested under `data`.
      const response =
        await this.axiosInstance.post<CloudbedsPostPaymentRawResponse>(
          '/postPayment',
          body,
          { headers: this.formHeaders(ctx.apiToken) },
        );
      const raw = response.data;
      if (!raw || !raw.success) {
        throw new CloudbedsAPIError(
          (raw as { message?: string })?.message ||
            'Cloudbeds postPayment reported failure',
          response.status,
        );
      }
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const {
        success: _success,
        message: _message,
        ...data
      } = raw as CloudbedsPostPaymentRawResponse & Record<string, unknown>;
      this.emitKpi(
        KpiStat.CloudbedsApiPostPayment,
        ctx.hotelId,
        payload.reservationID,
      );
      return data as CloudbedsPostPaymentResponseData;
    } catch (error) {
      this.emitKpiError(
        KpiStat.CloudbedsApiPostPaymentError,
        ctx.hotelId,
        payload.reservationID,
      );
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'postPayment');
    }
  }

  async postCreditCard(
    payload: CloudbedsPostCreditCardRequest,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsPostCreditCardResponseData> {
    try {
      logger.info('Cloudbeds postCreditCard', {
        propertyID: payload.propertyID,
        reservationID: payload.reservationID,
        hotelId: ctx.hotelId,
      });
      const body = encodeForm(payload as unknown as Record<string, unknown>);
      const response =
        await this.axiosInstance.post<CloudbedsPostCreditCardRawResponse>(
          '/postCreditCard',
          body,
          { headers: this.formHeaders(ctx.apiToken) },
        );
      const data = this.unwrap(
        response.data,
        'postCreditCard',
        response.status,
      );
      this.emitKpi(
        KpiStat.CloudbedsApiPostCreditCard,
        ctx.hotelId,
        payload.reservationID,
      );
      return data as CloudbedsPostCreditCardResponseData;
    } catch (error) {
      this.emitKpiError(
        KpiStat.CloudbedsApiPostCreditCardError,
        ctx.hotelId,
        payload.reservationID,
      );
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'postCreditCard');
    }
  }

  /**
   * Charges a stored payment method on a Cloudbeds reservation. A card that
   * needs 3DS comes back `pending` with `nextAction.details.url`.
   * https://developers.cloudbeds.com/reference/post_postcharge
   */
  async postCharge(
    payload: CloudbedsPostChargeRequest,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsPostChargeResponseData> {
    if (Boolean(payload.cardToken) === Boolean(payload.paymentMethodId)) {
      throw new CloudbedsConfigurationError(
        'Cloudbeds postCharge needs exactly one of cardToken or paymentMethodId',
      );
    }
    try {
      logger.info('Cloudbeds postCharge', {
        propertyID: payload.propertyID,
        reservationID: payload.reservationID,
        amount: payload.amount,
        currency: payload.currency,
        hotelId: ctx.hotelId,
      });
      const body = encodeForm(payload as unknown as Record<string, unknown>);
      const response =
        await this.axiosInstance.post<CloudbedsPostChargeRawResponse>(
          '/postCharge',
          body,
          { headers: this.formHeaders(ctx.apiToken) },
        );
      const data = this.unwrap(response.data, 'postCharge', response.status);
      this.emitKpi(
        KpiStat.CloudbedsApiPostCharge,
        ctx.hotelId,
        payload.reservationID,
      );
      return data as CloudbedsPostChargeResponseData;
    } catch (error) {
      this.emitKpiError(
        KpiStat.CloudbedsApiPostChargeError,
        ctx.hotelId,
        payload.reservationID,
      );
      if (error instanceof CloudbedsAPIError) throw error;
      this.wrapAxiosError(error, 'postCharge');
    }
  }

  /**
   * Returns door lock keys for a property, optionally filtered by reservation.
   * Uses the Cloudbeds Door Lock API v1 (v2 base URL).
   * https://developers.cloudbeds.com/reference/doorlockkeycontrollerindex-1
   */
  async getDoorLockKeys(
    query: CloudbedsDoorLockKeyQuery,
    ctx: CloudbedsCallContext,
  ): Promise<CloudbedsDoorLockKey[]> {
    try {
      logger.info('Cloudbeds getDoorLockKeys', {
        propertyId: query.propertyId,
        reservationId: query.reservationId,
        hotelId: ctx.hotelId,
      });
      const params: Record<string, string> = {};
      if (query.reservationId) {
        params.reservationId = query.reservationId;
      }
      if (query.subReservationId) {
        params.subReservationId = query.subReservationId;
      }
      const response =
        await this.doorLockAxiosInstance.get<CloudbedsDoorLockKeysResponse>(
          `/v1/keys/${query.propertyId}`,
          {
            params,
            headers: this.authHeaders(ctx.apiToken),
          },
        );
      return response.data?.data ?? [];
    } catch (error) {
      logger.warn('Cloudbeds getDoorLockKeys failed', {
        propertyId: query.propertyId,
        reservationId: query.reservationId,
        hotelId: ctx.hotelId,
        error: (error as Error).message,
      });
      return [];
    }
  }
}

const cloudbedsClient = new CloudbedsClient();
export default cloudbedsClient;
