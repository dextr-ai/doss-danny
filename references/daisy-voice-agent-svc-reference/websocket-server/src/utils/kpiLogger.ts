/**
 * KPI logger — CloudWatch EMF metric emission.
 *
 * ## Usage
 *
 * Import `logKpi` and a constant from `KpiStat`. Never pass raw strings as
 * `stat` — use the enum so metric names stay consistent across the codebase
 * and typos are caught at compile time.
 *
 * ```typescript
 * import { KpiStat, logKpi } from '../../utils/kpiLogger';
 *
 * logKpi({
 *   stat: KpiStat.PmsBookingCreated,
 *   value: 1,
 *   contextName: 'MyService.myMethod', // appears as a CloudWatch dimension
 *   clientId: hotel.assistant_phone_number ?? hotel.id,
 *   contextId: paymentId,              // optional; falls back to request ID
 * });
 * ```
 *
 * `clientId` falls back to the current async-local request context
 * (`assistantPhoneNumber` then `hotelId`) when omitted, and only becomes the
 * `'??'` sentinel if neither the argument nor the context has one.
 *
 * ## When to instrument
 *
 * - PMS API outcomes (booking created/cancelled/modified, availability, quote)
 * - Payment outcomes (success, failed, refund, autocharge, setup session)
 * - Reservation lifecycle events triggered by the system (stale cancellation)
 *
 * ## Adding new stats
 *
 * Add an entry to `KpiStat` below before calling `logKpi`. Follow the
 * `<domain>.<sub-domain>.<outcome>` naming convention.
 *
 * ## Infrastructure
 *
 * Each call emits one JSON line to stdout in AWS EMF format. CloudWatch Logs
 * agent picks it up and creates a metric under the `daisy-voice-agent-svc`
 * namespace, dimensioned by `stat`, `clientId` and `contextName`.
 *
 * Keep that dimension set fixed. A metric is billed per unique combination of
 * dimension values, and consumers key off the exact combination — widening it
 * both costs more and silently orphans anything watching the narrower shape.
 */

import { getRequestContext } from './requestContext';

export type KpiLogArgs = {
  stat: string;
  value: number;
  contextName: string;
  clientId?: string;
  contextId?: string;
};

export type KpiMetricUnit = 'Count';

export const KPI_NAMESPACE = 'daisy-voice-agent-svc';
export const KPI_METRIC_NAME = 'value';
export const KPI_METRIC_UNIT: KpiMetricUnit = 'Count';
export const KPI_MISSING_CLIENT_ID = '??';

/**
 * Canonical KPI stat names.
 *
 * Convention: `<domain>.<sub-domain>.<outcome>`
 *
 * Use these constants everywhere instead of raw strings so that dashboard
 * metric names stay consistent and typos are caught at compile time.
 */
export const KpiStat = {
  // ---- Payments ----
  /**
   * Universal: a card charge succeeded, for any provider and any charge
   * (deposit, autocharge, immediate charge). Log it wherever a charge gets a
   * result back, right when the provider answers.
   */
  PaymentSuccess: 'payment.success',
  /**
   * Universal counterpart of `payment.success`: the provider declined the
   * charge or the charge call failed. Our own checks that stop a charge before
   * the provider is called are not counted.
   */
  PaymentFailed: 'payment.failed',
  /** Payment link / setup session URL dispatched to the guest. */
  PaymentLinkSent: 'payment.link_sent',
  /** Dollar amount associated with a sent payment link. */
  PaymentLinkSentAmount: 'payment.link_sent_amount',
  /** Refund webhook confirmed as succeeded on Stripe's side. */
  PaymentRefundSucceeded: 'payment.refund_succeeded',
  /** Refund webhook confirmed as failed on Stripe's side. */
  PaymentRefundFailed: 'payment.refund_failed',
  /** Stripe invoice auto-charge for a zero-deposit booking succeeded. */
  PaymentAutochargeSucceeded: 'payment.autocharge_succeeded',
  /** Dollar amount collected by a successful autocharge. */
  PaymentAutochargeSucceededAmount: 'payment.autocharge_succeeded_amount',
  /** Stripe invoice auto-charge attempt failed. */
  PaymentAutochargeFailed: 'payment.autocharge_failed',
  /** Guest completed zero-deposit card capture (Stripe setup session or Shift4 card-on-file token save), no charge collected. */
  PaymentSetupSessionCompleted: 'payment.setup_session_completed',
  /**
   * Cloudbeds charged a different amount at booking than the review page
   * showed as due now (its reservation total differs from Daisy's quote, e.g.
   * a tax that is not switched on for the booking source).
   */
  PaymentCloudbedsChargeDiffersFromQuote:
    'payment.cloudbeds.charge_differs_from_quote',
  /** 3D Secure was applied to a Shift4 pre-authorization for a hotel with threeDS_config.enabled turned on. */
  PaymentShift4ThreeDSApplied: 'payment.shift4.3ds_applied',

  // ---- PMS bookings ----
  /** PMS reservation created successfully. */
  PmsBookingCreated: 'pms.booking.created',
  /** Rooms of a multi-room booking that failed after other rooms were booked. */
  PmsBookingPartiallyCreated: 'pms.booking.partially_created',
  /** PMS reservation cancelled successfully. */
  PmsBookingCancelled: 'pms.booking.cancelled',
  /** PMS reservation modified successfully. */
  PmsBookingModified: 'pms.booking.modified',
  /** A guest cancel or change at a hotel with `full_deposit` rates passed the non-refundable guard. */
  PmsBookingNonRefundableGuardAllowed:
    'pms.booking.non_refundable_guard.allowed',
  /** A guest cancel or change was refused because the booking is on a `full_deposit` (non-refundable) rate. */
  PmsBookingNonRefundableGuardRefused:
    'pms.booking.non_refundable_guard.refused',
  /** A guest cancel or change was refused because the booking's rate couldn't be read from the PMS. */
  PmsBookingNonRefundableGuardUnconfirmed:
    'pms.booking.non_refundable_guard.unconfirmed',

  /** An email guest's written confirmation was booked in the PMS with no payment. */
  PmsBookingWrittenConfirmationBooked:
    'pms.booking.written_confirmation.booked',
  /** A repeat written confirmation returned the booking already made for that stay. */
  PmsBookingWrittenConfirmationAlreadyBooked:
    'pms.booking.written_confirmation.already_booked',
  /** A written confirmation was refused: the rate isn't listed or the price changed. */
  PmsBookingWrittenConfirmationRefused:
    'pms.booking.written_confirmation.refused',
  /** A written confirmation failed when creating the PMS reservation. */
  PmsBookingWrittenConfirmationFailed:
    'pms.booking.written_confirmation.failed',

  /** A PMS product (e.g. Mews pet product) was attached to a reservation at creation. */
  PmsProductAdded: 'pms.product.added',
  /** Same-day booking refused before payment because the hotel's cutoff had passed. */
  PmsBookingSameDayCutoffRejected: 'pms.booking.same_day_cutoff_rejected',
  /** Reservation start had already passed at creation time — Mews would reject it. */
  PmsBookingPastStartRejected: 'pms.booking.past_start_rejected',
  /** Booking refused because a PMS restriction closed the rate/room for those dates. */
  PmsBookingRestrictionRejected: 'pms.booking.restriction_rejected',
  /** A room was sent with the guest's card to a PMS that takes the card in its create call, whatever the outcome. */
  PmsBookingCardSent: 'pms.booking.card_sent',
  /** A PMS that takes the card in its create call refused the booking. */
  PmsBookingCardRejected: 'pms.booking.card_rejected',
  /** A PMS create call got no answer or a server error, so the room may or may not be booked. */
  PmsBookingOutcomeUnknown: 'pms.booking.outcome_unknown',
  PmsCardVerificationApproved: 'pms.card_verification.approved',
  PmsCardVerificationDeclined: 'pms.card_verification.declined',
  PmsCardVerificationUnavailable: 'pms.card_verification.unavailable',
  PmsCardVerificationRateLimited: 'pms.card_verification.rate_limited',

  // ---- PMS API calls ----
  /** Availability check sent to a PMS. */
  PmsAvailabilityRequested: 'pms.availability.requested',
  /** Quote requested from a PMS. */
  PmsQuoteRequested: 'pms.quote.requested',
  /**
   * A raw PMS API call succeeded. Deliberately generic across providers:
   * one stat for every integration rather than a stat per provider/endpoint.
   */
  PmsApiCall: 'pms.api.call',
  /** A raw PMS API call failed. */
  PmsApiCallError: 'pms.api.call_error',

  // ---- Voice call lifecycle ----
  /** A voice call went in-progress (Vapi status-update). */
  CallStarted: 'call.started',
  /** A voice call ended (Vapi status-update). */
  CallEnded: 'call.ended',
  /** Vapi accepted a transfer of the call to a human/hotel destination (accepted, not answered). */
  CallTransferred: 'call.transferred',
  /**
   * Vapi accepted the named staff transfer tool's transfer to a person the
   * caller asked for (`call_forwarding_configuration.named_contacts`;
   * contextId = the contact's key). Accepted, not answered: the person may
   * still not pick up, and the call then comes back with the fallback message.
   */
  CallTransferredNamedContact: 'call.transferred.named_contact',
  /**
   * The named staff transfer tool transferred nobody, and the agent was told
   * to take a message: no such enabled contact, no hotel for the number, or
   * no control URL on the call. The reason is in the log.
   */
  CallNamedContactTransferRefused: 'call.named_contact_transfer.refused',
  /** Vapi refused the named staff transfer (4xx) or was never reached, or an unexpected error came before the request; the agent was told to take a message. */
  CallNamedContactTransferFailed: 'call.named_contact_transfer.failed',
  /**
   * The named staff transfer request got no clear answer (timeout, dropped
   * connection, 5xx), so Vapi may be transferring the call anyway; the agent
   * was told to wait, and to take a message only if the caller is still
   * there (contextId = the contact's key).
   */
  CallNamedContactTransferUnconfirmed:
    'call.named_contact_transfer.unconfirmed',

  // ---- Vapi structured outputs (end-of-call-report) ----
  /**
   * All structured outputs expected for this hotel's Vapi config —
   * "Customer Satisfaction", "Customer Frustration Score" and "Caller
   * Intent" always, plus "Availability Enquired", "Payment Link Sent" and
   * "Followup Availability" when
   * hotelConfiguration.followup_payment_link_configuration.enabled — were
   * present on the end-of-call-report's artifact.structuredOutputs.
   * Logged as 0/1 on every call (not just on absence) so the metric always
   * has data: a hotel's Vapi config dropping one of these outputs shows up
   * as this value going to 0 instead of a zeroed digest count noticed days
   * later. Flags that something is missing, not which output — check the
   * call's stored conversation record to pinpoint it.
   */
  VapiStructuredOutputsAllPresent: 'vapi.structured_output.all_present',
  /**
   * resolveGuestIntentFromVapiPayload produced an empty string — neither the
   * "Caller Intent" structured output nor the legacy
   * analysis.structuredData.intent fallback yielded a usable intent. Distinct
   * from VapiStructuredOutputsAllPresent going to 0: that one can be caused
   * by any expected output going missing; this one flags the call actually
   * ending up unclassified, which is what silently skews intent-keyed KPIs
   * (e.g. booking_intent_calls in getKpiSummary).
   */
  VapiGuestIntentUnresolved: 'vapi.guest_intent.unresolved',

  // ---- Vapi call recording ----
  /**
   * The end-of-call-report had no usable recording URL in artifact.recording
   * or any of the legacy fallback fields — the call has no recording at all.
   */
  VapiRecordingUrlMissing: 'vapi.recording.url_missing',
  /**
   * A recording URL was present but persisting it to S3 failed; we fall back
   * to storing the raw (often HIPAA/private) Vapi URL, which isn't
   * anonymously playable and may expire.
   */
  VapiRecordingS3UploadFailed: 'vapi.recording.s3_upload_failed',

  // ---- PMS external auth ----
  /** A PMS token was encrypted and stored in a hotel's external_auth_config. */
  PmsExternalAuthTokenStored: 'pms.external_auth.token_stored',
  /**
   * The reservation the PMS actually created costs a different amount than
   * the quote we spoke to the guest. Calry cannot bind a booking to a rate
   * plan, so this is the only detector for the PMS silently applying a
   * different rate than the one quoted.
   */
  PmsQuotedPriceMismatch: 'pms.quote.price_mismatch',
  /** OAuth client credentials (client_id/client_secret) were stored for a hotel. */
  PmsOAuthClientCredentialsStored:
    'pms.external_auth.client_credentials_stored',
  /** Cloudbeds Payments SDK key pair issued and stored for a hotel. */
  CloudbedsSdkApiKeyIssued: 'cloudbeds.sdk.api_key_issued',

  /** Email sent to hotel ops when a payment link expired without payment or human transfer. */
  PaymentLinkExpiryEmailSent: 'payment.link_expiry_email.sent',
  /** Email send failed for a payment link expiry notification. */
  PaymentLinkExpiryEmailFailed: 'payment.link_expiry_email.failed',
  /** Email copy of a guest message sent to the hotel's inbox. */
  EscalationEmailCopySent: 'escalation.email_copy.sent',
  /** Sending the email copy of a guest message failed. */
  EscalationEmailCopyFailed: 'escalation.email_copy.failed',
  /** An expired, unpaid booking link was posted as an escalation in the hotel's alerts chat. */
  PaymentLinkExpiryEscalationSent: 'payment.link_expiry_escalation.sent',
  /** Posting that escalation failed. */
  PaymentLinkExpiryEscalationFailed: 'payment.link_expiry_escalation.failed',

  // ---- Reservation lifecycle ----
  /** INACTIVE reservation cancelled by the stale-reservation cron. */
  ReservationStaleCancelled: 'reservation.stale_cancelled',
  /** Payment completed but the linked reservation never left INACTIVE (PMS creation failed). */
  ReservationPaidPmsCreationFailed: 'reservation.paid_pms_creation_failed',

  // ---- PMS reservation lookup (Stayntouch) ----
  /** Stayntouch external-ID lookup attempted. */
  StayntouchExternalIdLookup: 'stayntouch.external_id.lookup',
  /** Stayntouch external-ID lookup returned at least one result. */
  StayntouchExternalIdSuccess: 'stayntouch.external_id.success',

  // ---- Cloudbeds API client calls ----
  CloudbedsApiGetRooms: 'cloudbeds.api.get_rooms',
  CloudbedsApiGetRoomsError: 'cloudbeds.api.get_rooms_error',
  CloudbedsApiGetRoomTypesCatalog: 'cloudbeds.api.get_room_types_catalog',
  CloudbedsApiGetRoomTypesCatalogError:
    'cloudbeds.api.get_room_types_catalog_error',
  CloudbedsApiGetRoomTypes: 'cloudbeds.api.get_room_types',
  CloudbedsApiGetRoomTypesError: 'cloudbeds.api.get_room_types_error',
  CloudbedsApiGetAvailableRoomTypes: 'cloudbeds.api.get_available_room_types',
  CloudbedsApiGetAvailableRoomTypesError:
    'cloudbeds.api.get_available_room_types_error',
  CloudbedsApiGetRate: 'cloudbeds.api.get_rate',
  CloudbedsApiGetRateError: 'cloudbeds.api.get_rate_error',
  CloudbedsApiPostReservation: 'cloudbeds.api.post_reservation',
  CloudbedsApiPostReservationError: 'cloudbeds.api.post_reservation_error',
  CloudbedsApiPutReservation: 'cloudbeds.api.put_reservation',
  CloudbedsApiPutReservationError: 'cloudbeds.api.put_reservation_error',
  CloudbedsApiGetTaxesAndFees: 'cloudbeds.api.get_taxes_and_fees',
  CloudbedsApiGetTaxesAndFeesError: 'cloudbeds.api.get_taxes_and_fees_error',
  CloudbedsApiGetItems: 'cloudbeds.api.get_items',
  CloudbedsApiGetItemsError: 'cloudbeds.api.get_items_error',
  CloudbedsApiPostItem: 'cloudbeds.api.post_item',
  CloudbedsApiPostItemError: 'cloudbeds.api.post_item_error',
  CloudbedsApiGetPaymentMethods: 'cloudbeds.api.get_payment_methods',
  CloudbedsApiGetPaymentMethodsError: 'cloudbeds.api.get_payment_methods_error',
  CloudbedsApiPostReservationNote: 'cloudbeds.api.post_reservation_note',
  CloudbedsApiPostReservationNoteError:
    'cloudbeds.api.post_reservation_note_error',
  CloudbedsApiPostRoomAssign: 'cloudbeds.api.post_room_assign',
  CloudbedsApiPostRoomAssignError: 'cloudbeds.api.post_room_assign_error',
  CloudbedsApiGetReservation: 'cloudbeds.api.get_reservation',
  CloudbedsApiGetReservationError: 'cloudbeds.api.get_reservation_error',
  CloudbedsApiGetReservationsBySource:
    'cloudbeds.api.get_reservations_by_source',
  CloudbedsApiGetReservationsBySourceError:
    'cloudbeds.api.get_reservations_by_source_error',
  CloudbedsApiGetReservationsWithRateDetails:
    'cloudbeds.api.get_reservations_with_rate_details',
  CloudbedsApiGetReservationsWithRateDetailsError:
    'cloudbeds.api.get_reservations_with_rate_details_error',
  CloudbedsApiGetReservationsByGuestName:
    'cloudbeds.api.get_reservations_by_guest_name',
  CloudbedsApiGetReservationsByGuestNameError:
    'cloudbeds.api.get_reservations_by_guest_name_error',
  CloudbedsApiGetReservationsByCheckInDate:
    'cloudbeds.api.get_reservations_by_check_in_date',
  CloudbedsApiGetReservationsByCheckInDateError:
    'cloudbeds.api.get_reservations_by_check_in_date_error',
  CloudbedsApiGetReservationsByCheckOutDate:
    'cloudbeds.api.get_reservations_by_check_out_date',
  CloudbedsApiGetReservationsByCheckOutDateError:
    'cloudbeds.api.get_reservations_by_check_out_date_error',
  CloudbedsApiPostPayment: 'cloudbeds.api.post_payment',
  CloudbedsApiPostPaymentError: 'cloudbeds.api.post_payment_error',
  CloudbedsApiPostCreditCard: 'cloudbeds.api.post_credit_card',
  CloudbedsApiPostCreditCardError: 'cloudbeds.api.post_credit_card_error',
  CloudbedsApiPostCharge: 'cloudbeds.api.post_charge',
  CloudbedsApiPostChargeError: 'cloudbeds.api.post_charge_error',
  CloudbedsApiGetGuestList: 'cloudbeds.api.get_guest_list',
  CloudbedsApiGetGuestListError: 'cloudbeds.api.get_guest_list_error',
  CloudbedsApiGetReservationsByGuestId:
    'cloudbeds.api.get_reservations_by_guest_id',
  CloudbedsApiGetReservationsByGuestIdError:
    'cloudbeds.api.get_reservations_by_guest_id_error',
  CloudbedsApiGetFiscalDocuments: 'cloudbeds.api.get_fiscal_documents',
  CloudbedsApiGetFiscalDocumentsError:
    'cloudbeds.api.get_fiscal_documents_error',
  CloudbedsApiEmailFiscalDocument: 'cloudbeds.api.email_fiscal_document',
  CloudbedsApiEmailFiscalDocumentError:
    'cloudbeds.api.email_fiscal_document_error',
  CloudbedsApiCreateInvoice: 'cloudbeds.api.create_invoice',
  CloudbedsApiCreateInvoiceError: 'cloudbeds.api.create_invoice_error',
  CloudbedsApiGetAccountingTransactions:
    'cloudbeds.api.get_accounting_transactions',
  CloudbedsApiGetAccountingTransactionsError:
    'cloudbeds.api.get_accounting_transactions_error',

  // ---- Cloudbeds reservation service ----
  /** Cloudbeds room availability quote requested. */
  CloudbedsReservationAvailabilityRequested:
    'cloudbeds.reservation.availability_requested',
  /** Cloudbeds reservation created via the service layer. */
  CloudbedsReservationCreated: 'cloudbeds.reservation.created',
  /** Requested-room checks at booking time, one count per outcome. */
  CloudbedsRequestedRoomFree: 'cloudbeds.requested_room.free',
  CloudbedsRequestedRoomNotFound: 'cloudbeds.requested_room.not_found',
  CloudbedsRequestedRoomOtherType: 'cloudbeds.requested_room.other_type',
  CloudbedsRequestedRoomAmbiguous: 'cloudbeds.requested_room.ambiguous',
  CloudbedsRequestedRoomTaken: 'cloudbeds.requested_room.taken',
  CloudbedsRequestedRoomCheckFailed: 'cloudbeds.requested_room.check_failed',
  /** A booking's requested room ended up on the Cloudbeds reservation. */
  CloudbedsRequestedRoomAssigned: 'cloudbeds.requested_room.assigned',
  /** A booking's requested room could not be assigned; staff got a note. */
  CloudbedsRequestedRoomNotAssigned: 'cloudbeds.requested_room.not_assigned',
  /** Couldn't read the reservation back to see whether the requested room stuck; staff got a note. */
  CloudbedsRequestedRoomUnchecked: 'cloudbeds.requested_room.unchecked',
  /** Cloudbeds refused the reservation with the requested room; it was booked without it. */
  CloudbedsRequestedRoomRefusedAtBooking:
    'cloudbeds.requested_room.refused_at_booking',
  /** Cloudbeds reservation cancelled via the service layer. */
  CloudbedsReservationCancelled: 'cloudbeds.reservation.cancelled',
  /** Reservation lookup by external ID returned at least one result. */
  CloudbedsReservationLookupSuccess: 'cloudbeds.reservation.lookup_success',
  /** Reservation lookup by external ID returned no results. */
  CloudbedsReservationLookupNoResult: 'cloudbeds.reservation.lookup_no_result',

  // ---- Cloudbeds public rate plans (rate_code_config.public_rate_plans) ----
  /** The quoted rate plan was no longer offered for the stay, or its price had changed, at booking time; nothing was booked. */
  CloudbedsRatePlanNoLongerOffered: 'cloudbeds.rate_plan.no_longer_offered',
  // ---- Guest-name lookup with a check-out date or reservation id ending, name as heard (getReservationDetails) ----
  /** The stays with that detail had one guest with exactly the name the caller said. */
  PmsNameLookupDateExactMatched: 'pms.name_lookup.date_exact_matched',
  /** The stays with that detail had one guest whose name sounds like or is close to the one said. */
  PmsNameLookupDateFuzzyMatched: 'pms.name_lookup.date_fuzzy_matched',
  /** Guests on more than one of those stays fit the name said, so only their first names were returned. */
  PmsNameLookupSeveral: 'pms.name_lookup.several',
  /** The PMS couldn't be asked for the stays with that detail, or didn't answer in time. */
  PmsNameLookupFailed: 'pms.name_lookup.failed',
  /** No stay with that detail fit the name (or the PMS didn't answer), but the exact name search found it. */
  PmsNameLookupFallbackMatched: 'pms.name_lookup.fallback_matched',
  /** Neither the stays with that detail nor the exact name search found the guest. */
  PmsNameLookupNotFound: 'pms.name_lookup.not_found',

  // ---- Cloudbeds door-code resolution (POST /daisy/reservation/door-code) ----
  /** At least one door code was read from Cloudbeds for a stay the caller is verified on. */
  CloudbedsDoorCodeResolved: 'cloudbeds.door_code.resolved',
  /** The caller's stay was verified, but Cloudbeds held no door code for it. */
  CloudbedsDoorCodeNotFound: 'cloudbeds.door_code.not_found',
  /**
   * No code was given: no caller ID, no such reservation (or none in house
   * with the caller ID), the caller ID isn't on the reservation, or the stay
   * isn't active or doesn't cover today. The reason is in the log.
   */
  CloudbedsDoorCodeRefused: 'cloudbeds.door_code.refused',
  /** Cloudbeds (or Daisy's own booking lookup) couldn't be asked, or didn't answer in time. */
  CloudbedsDoorCodeLookupFailed: 'cloudbeds.door_code.lookup_failed',

  // ---- Guest invoice by email (POST /daisy/guest-verification/send-invoice) ----
  /** The stay's existing Cloudbeds invoice was emailed to the reservation's email. */
  CloudbedsGuestInvoiceEmailedExisting:
    'cloudbeds.guest_invoice.emailed_existing',
  /** The stay had no invoice: Cloudbeds created one and emails it to the reservation's email. */
  CloudbedsGuestInvoiceCreated: 'cloudbeds.guest_invoice.created',
  /**
   * No invoice was sent: not Cloudbeds or not enabled, not verified on this
   * call, too many sends, not checked out, too old, no email on the
   * reservation, or nothing to invoice. The reason is in the log.
   */
  CloudbedsGuestInvoiceRefused: 'cloudbeds.guest_invoice.refused',
  /**
   * Cloudbeds couldn't be read, or refused or didn't answer the email or
   * create call: the invoice may not have been sent.
   */
  CloudbedsGuestInvoiceFailed: 'cloudbeds.guest_invoice.failed',

  // ---- RemoteLock API client calls ----
  RemoteLockAccessPersonsFetched: 'remotelock.api.access_persons_fetched',
  RemoteLockAccessPersonsError: 'remotelock.api.access_persons_error',
  RemoteLockUserFetched: 'remotelock.api.user_fetched',

  // ---- RemoteLock marketplace authorization ----
  /** A hotel authorized Dextr from the RemoteLock marketplace. */
  RemoteLockAuthorizationCompleted: 'remotelock.oauth.authorization_completed',

  // ---- Mews marketplace integration ----
  /** A hotel connected Dextr from the Mews Marketplace (IntegrationCreated webhook); a Mews retry counts again. */
  MewsIntegrationCreated: 'mews.integration.created',

  // ---- RemoteLock door-code resolution ----
  /** Exactly one RemoteLock access guest matched the reservation; PIN returned. */
  RemoteLockDoorCodeResolved: 'remotelock.door_code.resolved',
  /** Multiple access guests matched; PIN returned from the newest match. */
  RemoteLockDoorCodeAmbiguous: 'remotelock.door_code.ambiguous',
  /** No access guest matched the reservation; caller escalated. */
  RemoteLockDoorCodeNotFound: 'remotelock.door_code.not_found',
  /**
   * A guest-name + check-out-date lookup still matched several bookings, so no
   * PIN was released and the caller was asked for their booking ID.
   */
  RemoteLockDoorCodeGuestNameAmbiguous:
    'remotelock.door_code.guest_name_ambiguous',

  // ---- StayNTouch door-code resolution ----
  /** A numeric ROOM_PIN was returned for the StayNTouch reservation. */
  StayntouchDoorCodeResolved: 'stayntouch.door_code.resolved',
  /** No usable numeric ROOM_PIN was found for the StayNTouch reservation. */
  StayntouchDoorCodeNotFound: 'stayntouch.door_code.not_found',

  // ---- Lockbox log (hotel-kept lockbox assignments, POST /daisy/lockbox-code and /lockbox-code/by-name) ----
  /** At least one lockbox matched the caller's rooms on the reservation; its code was returned. */
  LockboxCodeResolved: 'lockbox.code.resolved',
  /**
   * The log has assignments for the date, but no lockbox matched the caller's
   * rooms, or only a blank-room box another arrival's name also fits.
   */
  LockboxCodeNotFound: 'lockbox.code.not_found',
  /**
   * A room's OPEN box or a blank-room box would have matched, but the log
   * names a guest on the reservation on a box that isn't filed under one of
   * its rooms (another room, or none), so no box was given.
   */
  LockboxCodeNameOnOtherBox: 'lockbox.code.name_on_other_box',
  /** Neither the Today tab nor the Archive has assignments for today: the log is stale. */
  LockboxLogNoAssignment: 'lockbox.log.no_assignment',
  /** The log could not be downloaded (Dropbox token refresh or file download failed). */
  LockboxLogFetchFailed: 'lockbox.log.fetch_failed',
  /** The downloaded file is not a readable workbook, or its layout changed. */
  LockboxLogParseFailed: 'lockbox.log.parse_failed',
  /**
   * The booking can't have a code: no such reservation, not active, not
   * checking in on the assignment date, or no room assigned.
   */
  LockboxReservationNotVerified: 'lockbox.reservation.not_verified',
  /** The name or room the agent sent isn't a guest's or a room on the reservation. */
  LockboxReservationMismatch: 'lockbox.reservation.mismatch',
  /**
   * The reservation still owes a balance, or the PMS gave none that can be
   * read: the hotel collects it before a self check-in.
   */
  LockboxReservationBalanceDue: 'lockbox.reservation.balance_due',
  /**
   * The PMS couldn't be asked (error, timeout, or a PMS that can't load a
   * reservation by id): for the reservation, or for the same-name check a
   * blank-room box needs. Also a request by name whose caller is on more
   * than one reservation (with `lockbox.name_lookup.ambiguous`).
   */
  LockboxReservationLookupFailed: 'lockbox.reservation.lookup_failed',
  /** A request without a booking id found tonight's reservation(s) by the caller ID. */
  LockboxPhoneLookupCallerIdMatched: 'lockbox.phone_lookup.caller_id_matched',
  /**
   * A request without a booking id found tonight's reservation(s) by a phone
   * number the caller gave, with a guest's last name on them.
   */
  LockboxPhoneLookupBookingPhoneMatched:
    'lockbox.phone_lookup.booking_phone_matched',
  /**
   * A request without a booking id found no live arrival tonight with a guest
   * with the phone number (and, for a number the caller gave, their last name).
   */
  LockboxPhoneLookupNotFound: 'lockbox.phone_lookup.not_found',
  /**
   * A request by name found tonight's reservation by the last name it is
   * under, its check-out date and the caller's own name on it.
   */
  LockboxNameLookupMatched: 'lockbox.name_lookup.matched',
  /**
   * A request by name found no live arrival tonight with the last name and
   * check-out date that has a guest with the caller's name.
   */
  LockboxNameLookupNotFound: 'lockbox.name_lookup.not_found',
  /**
   * A request by name found the caller's name on more than one of tonight's
   * reservations, so none was used.
   */
  LockboxNameLookupAmbiguous: 'lockbox.name_lookup.ambiguous',

  // ---- Code texts (door_lock_config.code_sms) ----
  /** A lockbox or door code given on a call was also texted to the caller's number. */
  DoorLockCodeSmsSent: 'door_lock.code_sms.sent',
  /**
   * The hotel texts codes, but this one wasn't: no SMS number or Twilio
   * configuration, or Twilio refused it or didn't answer in time.
   */
  DoorLockCodeSmsFailed: 'door_lock.code_sms.failed',

  // ---- Business-inquiry texts to staff (call_forwarding_configuration.business_inquiry_sms) ----
  /** A business inquiry was texted to one of the hotel's configured staff numbers. */
  EscalationBusinessInquirySmsSent: 'escalation.business_inquiry_sms.sent',
  /**
   * The hotel texts business inquiries, but one staff number didn't get it:
   * no SMS number or Twilio configuration, or Twilio refused it or didn't
   * answer in time. One per number.
   */
  EscalationBusinessInquirySmsFailed: 'escalation.business_inquiry_sms.failed',

  // ---- Guest check by text code (door_lock_config.guest_verification = sms_code) ----
  /** A one-time code was texted to the guest's mobile number on the reservation. */
  DoorLockGuestVerificationSent: 'door_lock.guest_verification.sent',
  /**
   * No code was sent (not enabled, no such stay, the name isn't a guest on
   * it, it isn't active today, no mobile number, too many codes), or a code
   * read back can't be used (no such check on this call, expired). The
   * reason is in the log.
   */
  DoorLockGuestVerificationRefused: 'door_lock.guest_verification.refused',
  /** Cloudbeds couldn't be read, or the code couldn't be texted (no SMS setup, Twilio refused or timed out). */
  DoorLockGuestVerificationFailed: 'door_lock.guest_verification.failed',
  /** The caller read back the right code. */
  DoorLockGuestVerificationPassed: 'door_lock.guest_verification.passed',
  /** The caller read back a wrong code, or had no tries left. */
  DoorLockGuestVerificationWrongCode: 'door_lock.guest_verification.wrong_code',
  /**
   * After a passed check, the door code was texted or emailed to the guest's
   * contact on the reservation (`POST /daisy/guest-verification/send-door-code`).
   */
  DoorLockDoorCodeDeliverySent: 'door_lock.door_code_delivery.sent',
  /**
   * No door code was sent: not enabled, not verified on this call, too many
   * sends, no such contact, or the stay can't have a code. The reason is in
   * the log.
   */
  DoorLockDoorCodeDeliveryRefused: 'door_lock.door_code_delivery.refused',
  /** Cloudbeds couldn't be read, or Twilio or SES refused or timed out. */
  DoorLockDoorCodeDeliveryFailed: 'door_lock.door_code_delivery.failed',
  /**
   * After a passed door-code check, the hotel's parking registration link
   * was texted or emailed to the guest's contact on the reservation
   * (`POST /daisy/guest-verification/send-door-code`, `send: parking_link`).
   */
  DoorLockParkingLinkDeliverySent: 'door_lock.parking_link_delivery.sent',
  /**
   * No parking link was sent: not enabled, no link for the hotel, not
   * verified on this call, too many sends, no such contact, or the stay isn't
   * live today. The reason is in the log.
   */
  DoorLockParkingLinkDeliveryRefused: 'door_lock.parking_link_delivery.refused',
  /** Cloudbeds couldn't be read, or Twilio or SES refused or timed out. */
  DoorLockParkingLinkDeliveryFailed: 'door_lock.parking_link_delivery.failed',

  // ---- Alfred external-partner door code ----
  /** Alfred door-code request withheld because no ongoing/upcoming reservation was fully paid. */
  AlfredDoorCodeRestricted: 'alfred.door_code.restricted',

  // ---- RemoteLock access-person passthrough (partner-driven) ----
  /**
   * A partner service (Alfred) fetched an access person through the internal
   * passthrough endpoint. Separate from the client-level stats so the
   * webhook-driven volume is distinguishable from the voice path's.
   */
  RemoteLockAccessPersonFetched: 'remotelock.access_person.fetched',
  /** The partner-driven access-person fetch failed for any reason. */
  RemoteLockAccessPersonFetchError: 'remotelock.access_person.fetch_error',

  // ---- Auth migration (Core JWT vs Daisy/native JWT) ----
  /** Request authenticated via Dextr Core JWT. */
  AuthCoreAccepted: 'auth.core.accepted',
  /** Request authenticated via Daisy (native) JWT. */
  AuthNativeAccepted: 'auth.native.accepted',

  // ---- Inbound x-api-key auth (apiKeyMiddleware) ----
  /** Request authenticated with a key from DAISY_INBOUND_API_KEYS_EXPIRED (rotation bridge). */
  AuthApiKeyExpiredAccepted: 'auth.api_key.expired_accepted',
  /** Request rejected because its x-api-key header was missing or matched no configured key. */
  AuthApiKeyRejected: 'auth.api_key.rejected',

  // ---- Guest conversation logs endpoints (/api/guest-logs, read by the api-gateway) ----
  /** A guest logs request answered 200 for the token's hotel. */
  GuestLogsRequest: 'guest_logs.request.ok',
  /** A guest logs request answered 4xx: no hotel in the token, an unknown hotel, call or conversation, or a bad query. */
  GuestLogsRequestRefused: 'guest_logs.request.refused',
  /** A guest logs request answered 500. */
  GuestLogsRequestFailed: 'guest_logs.request.failed',
  /** A call detail was returned without its recording link because the link could not be signed. */
  GuestLogsRecordingLinkFailed: 'guest_logs.recording_link.failed',

  // ---- Messages to guests sent through the public API (/api/guest-conversations, from the api-gateway) ----
  /** A message was sent to a guest for an API key. */
  GuestMessageSent: 'guest_messages.send.ok',
  /** A dry run answered 200 with the text the guest would get; nothing was sent. */
  GuestMessagePreviewed: 'guest_messages.send.previewed',
  /** A send answered 4xx: no permission, unknown or closed conversation, bad body... */
  GuestMessageRefused: 'guest_messages.send.refused',
  /** A send answered 500 (the SMS could not be sent). */
  GuestMessageFailed: 'guest_messages.send.failed',

  // ---- Escalations read and updated through the public API (/api/guest-escalations, from the api-gateway) ----
  /** An escalation list or detail request answered 200. */
  GuestEscalationsRead: 'guest_escalations.read.ok',
  /** A status change was applied. */
  GuestEscalationStatusChanged: 'guest_escalations.status.changed',
  /** A status change answered 200 without changing anything (same status, or a dry run). */
  GuestEscalationStatusUnchanged: 'guest_escalations.status.unchanged',
  /** A request answered 4xx: no permission, unknown escalation, bad query... */
  GuestEscalationsRefused: 'guest_escalations.request.refused',
  /** A request answered 500. */
  GuestEscalationsFailed: 'guest_escalations.request.failed',
  /** A status was saved but the alert in the hotel's chat could not be updated. */
  GuestEscalationAlertUpdateFailed: 'guest_escalations.alert_update.failed',

  // ---- Opera cashiering (through Calry passthrough) ----
  /** A card was exchanged for an OPI token. */
  OperaCardTokenized: 'opera.card.tokenized',
  /** Token exchange failed for a reason other than a decline. */
  OperaCardTokenizationFailed: 'opera.card.tokenization_failed',
  /** The payment service provider declined the card at token exchange. */
  OperaCardDeclined: 'opera.card.declined',
  /** An OPI token was attached to an Opera reservation. */
  OperaCardAttached: 'opera.card.attached',
  /** Attaching the token to the reservation failed — Opera cannot settle. */
  OperaCardAttachFailed: 'opera.card.attach_failed',
  /** A deposit was posted to an Opera folio. */
  OperaDepositPosted: 'opera.deposit.posted',
  /** Posting a deposit to an Opera folio failed. */
  OperaDepositFailed: 'opera.deposit.failed',
  /**
   * Money collected on Stripe or Shift4 was recorded on the Opera folio.
   * Distinct from `OperaDepositPosted`, which is money Opera itself settled.
   */
  OperaPaymentRecorded: 'opera.payment.recorded',
  /**
   * Recording an externally collected payment failed. The guest has been
   * charged and the booking stands, so this always needs reconciling by hand.
   */
  OperaPaymentRecordFailed: 'opera.payment.record_failed',
  /** A refund reversal was posted to an Opera folio. */
  OperaRefundPosted: 'opera.refund.posted',
  /** Posting a refund reversal to an Opera folio failed. */
  OperaRefundFailed: 'opera.refund.failed',
  /** Opera settled the remaining balance on the auto-charge schedule. */
  OperaAutochargeSuccess: 'opera.autocharge.success',
  /** Opera failed to settle the remaining balance. */
  OperaAutochargeFailure: 'opera.autocharge.failure',

  // ---- Manager escalation reply ----
  EscalationResponseSent: 'escalation.response.sent',
  EscalationResponseFailed: 'escalation.response.failed',

  // ---- Emergency phone alert (call_forwarding_configuration.emergency_phone_alert) ----
  /** VAPI accepted the call that reads a guest's emergency to the manager on duty. */
  EscalationEmergencyPhoneAlertPlaced:
    'escalation.emergency_phone_alert.placed',
  /**
   * No call was placed by design: the hotel hasn't turned the alert on, no
   * manager number resolves now, or the manager number or the caller is the
   * hotel's own AI number.
   */
  EscalationEmergencyPhoneAlertRefused:
    'escalation.emergency_phone_alert.refused',
  /**
   * The alert is on but the manager isn't being phoned: the hotel's AI number
   * isn't in VAPI, or VAPI refused the call, failed or didn't answer in time.
   */
  EscalationEmergencyPhoneAlertFailed:
    'escalation.emergency_phone_alert.failed',

  // ---- Urgent alert (call_forwarding_configuration.urgent_alert) ----
  /** The agent reported an urgent problem and Daisy started phoning the manager and backups. */
  EscalationUrgentAlertStarted: 'escalation.urgent_alert.started',
  /** Someone pressed 1 on an alert call, or moved the escalation out of OPEN. */
  EscalationUrgentAlertAcknowledged: 'escalation.urgent_alert.acknowledged',
  /** Nobody confirmed within the alert's `max_minutes`, so Daisy stopped calling. */
  EscalationUrgentAlertUnanswered: 'escalation.urgent_alert.unanswered',
  /** Twilio accepted an alert call to a manager or backup (one per call). */
  EscalationUrgentAlertCallPlaced: 'escalation.urgent_alert.call_placed',
  /** Twilio refused an alert call, or Daisy could not follow it (one per call). */
  EscalationUrgentAlertCallFailed: 'escalation.urgent_alert.call_failed',
  /** An alert text went to a manager or backup (one per text). */
  EscalationUrgentAlertSmsSent: 'escalation.urgent_alert.sms_sent',
  /** An alert text was not sent (one per text). */
  EscalationUrgentAlertSmsFailed: 'escalation.urgent_alert.sms_failed',

  // ---- Same-day booking phone alert (call_forwarding_configuration.same_day_booking_phone_alert) ----
  /** VAPI accepted the call that tells the manager on duty about a same-day booking. */
  EscalationSameDayBookingPhoneAlertPlaced:
    'escalation.same_day_booking_phone_alert.placed',
  /**
   * A same-day booking in the alert's hours phoned no one by design: no
   * manager number resolves now, or it is the hotel's own AI number. Bookings
   * for other days, outside the hours or at hotels without the alert aren't
   * counted.
   */
  EscalationSameDayBookingPhoneAlertRefused:
    'escalation.same_day_booking_phone_alert.refused',
  /**
   * The alert applies but the manager isn't being phoned: the hotel's AI
   * number isn't in VAPI, or VAPI refused the call, failed or didn't answer
   * in time.
   */
  EscalationSameDayBookingPhoneAlertFailed:
    'escalation.same_day_booking_phone_alert.failed',

  // ---- Microsoft Teams ----
  /** A new message was posted to a Teams channel (edits are not counted). */
  TeamsMessageSent: 'teams.message.sent',
  /** Posting to a Teams channel failed: app not installed there, throttled past the retry limit, or an API error. */
  TeamsMessageSendFailed: 'teams.message.send_failed',
  /**
   * A message activity (thread reply, command or button click) passed Bot
   * Framework JWT validation and came from the tenant the channel was first
   * seen in. Reactions and install events are not counted.
   */
  TeamsMessageReceived: 'teams.message.received',

  // ---- Slack (hotel chat bot) ----
  /** A new message was posted to a Slack channel (edits are not counted). */
  SlackMessageSent: 'slack.message.sent',
  /** Posting to a Slack channel failed: no usable install, bot not in the channel, throttled past the retry limit, or an API error. */
  SlackMessageSendFailed: 'slack.message.send_failed',
  /**
   * A message event (thread reply or `@Daisy link`) or a button click passed
   * signature validation and came from the workspace the hotel installed the
   * app in. Reactions and install events are not counted.
   */
  SlackMessageReceived: 'slack.message.received',
  /** A hotel completed the Slack "Add to Slack" install. */
  SlackInstallCompleted: 'slack.install.completed',
  /** Slack reported the app uninstalled or its token revoked for a workspace. */
  SlackInstallRevoked: 'slack.install.revoked',

  // ---- Email (hotel chat provider) ----
  /** A hotel chat message was emailed to a hotel on `notification_type = 'email'`. */
  EmailMessageSent: 'email.message.sent',
  /** Emailing a hotel chat message failed: invalid address or an SES error. */
  EmailMessageSendFailed: 'email.message.send_failed',

  // ---- Loyal guest lookup (call_forwarding_configuration.loyal_guest, POST /daisy/guest/loyalty) ----
  /** The caller's number has at least `min_stays` stays at the hotel and its sister hotels. */
  GuestLoyaltyLookupLoyal: 'guest_loyalty.lookup.loyal',
  /** Looked up: no stays for the caller's number, or fewer than `min_stays`. */
  GuestLoyaltyLookupNotLoyal: 'guest_loyalty.lookup.not_loyal',
  /** No hotel's PMS could be read in time; the agent carries on as for any caller. */
  GuestLoyaltyLookupFailed: 'guest_loyalty.lookup.failed',
  /** No caller number to look up (web chat, email, hidden caller ID): carries on as for any caller. */
  GuestLoyaltyLookupNoCallerNumber: 'guest_loyalty.lookup.no_caller_number',

  // ---- Cross-sell (sister property) ----
  CrossSellAvailabilityRequested: 'cross_sell.availability.requested',
  CrossSellAvailabilityFound: 'cross_sell.availability.found',
  CrossSellAvailabilityNoneFound: 'cross_sell.availability.none_found',
  /** One sister hotel's PMS availability check failed or timed out (contextId = sister hotel id). */
  CrossSellAvailabilityCheckFailed: 'cross_sell.availability.check_failed',

  // ---- Agent tools (POST /agent-tools/*) ----
  /**
   * A date check couldn't answer because the property's Google Sheet couldn't
   * be read (not shared with the service account, wrong link) or has rows
   * that don't parse. The agent is told not to guess; someone must fix the sheet.
   */
  AgentToolsDateCheckUnavailable: 'agent_tools.date_check.unavailable',
  /** An agent (Doss) replaced a tab of a property's availability sheet (contextId = sheet id). */
  AgentToolsAvailabilitySheetWritten: 'agent_tools.availability_sheet.written',
  /** A sheet write was refused because the new rows don't parse; nothing was saved. */
  AgentToolsAvailabilitySheetWriteRefused:
    'agent_tools.availability_sheet.write_refused',
  /** A sheet write failed at Google (not shared as Editor, network); nothing was saved. */
  AgentToolsAvailabilitySheetWriteFailed:
    'agent_tools.availability_sheet.write_failed',
  /** A token-scoped caller asked for a sheet that isn't its hotel's saved availability sheet. */
  AgentToolsAvailabilitySheetAccessRefused:
    'agent_tools.availability_sheet.access_refused',
  /** One request to the Google Sheets API from the availability-sheet editor (read or write), counted before it is sent. */
  AgentToolsGoogleSheetsRequest: 'agent_tools.google_sheets.request',

  // ---- Guest memory ----
  /** A guest's memory was saved after a call, text, chat or email. */
  GuestMemorySaved: 'guest_memory.record.saved',
  /** A call started with a memory of the caller (VAPI assistant-request). */
  GuestMemoryCallRemembered: 'guest_memory.call.remembered',
  /** A call started with no memory of the caller (new guest, or memory off). */
  GuestMemoryCallNew: 'guest_memory.call.new',
  /** The memory lookup at call start failed or was too slow; the call went ahead without it. */
  GuestMemoryCallLookupFailed: 'guest_memory.call.lookup_failed',
  /** The daily retention sweep ran for a hotel; the value is how many memories it deleted. */
  GuestMemoryRetentionSwept: 'guest_memory.retention.swept',
  /** The daily retention sweep failed for a hotel. */
  GuestMemoryRetentionFailed: 'guest_memory.retention.failed',
} as const;

export type KpiStatValue = (typeof KpiStat)[keyof typeof KpiStat];

type KpiEmfLogObject = Record<string, unknown>;

const KPI_DIMENSIONS: readonly (readonly string[])[] = [
  ['stat', 'clientId', 'contextName'],
];

/** Emits one EMF JSON line to stdout for CloudWatch metric extraction. */
export function logKpi(args: KpiLogArgs): void {
  try {
    const emfLogObject = buildKpiEmfLogObject(args);
    console.log(JSON.stringify(emfLogObject));
  } catch (err) {
    console.warn('logKpi failed');
  }
}

function buildKpiEmfLogObject(args: KpiLogArgs): KpiEmfLogObject {
  const resolvedClientId = resolveKpiClientId(args.clientId);
  const resolvedContextId = resolveKpiContextId(args.contextId);
  const result: KpiEmfLogObject = {
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [
        {
          Namespace: KPI_NAMESPACE,
          Dimensions: KPI_DIMENSIONS.map((dimensionSet) => [...dimensionSet]),
          Metrics: [{ Name: KPI_METRIC_NAME, Unit: KPI_METRIC_UNIT }],
        },
      ],
    },
    stat: args.stat,
    value: args.value,
    clientId: resolvedClientId,
    contextName: args.contextName,
  };
  if (resolvedContextId !== undefined) {
    result.contextId = resolvedContextId;
  }
  return result;
}

function resolveKpiClientId(clientId: string | undefined): string {
  if (clientId !== undefined && clientId !== '') {
    return clientId;
  }
  const context = getRequestContext();
  const fallback = context?.assistantPhoneNumber ?? context?.hotelId;
  if (fallback !== undefined && fallback !== '') {
    return fallback;
  }
  return KPI_MISSING_CLIENT_ID;
}

function resolveKpiContextId(
  contextId: string | undefined,
): string | undefined {
  if (contextId !== undefined && contextId !== '') {
    return contextId;
  }
  return getRequestContext()?.requestId;
}
