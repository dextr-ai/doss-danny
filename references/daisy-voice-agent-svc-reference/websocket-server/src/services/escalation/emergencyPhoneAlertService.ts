import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';
import { isSamePhone } from '../../lockbox/matching/callerMatch';
import { Hotel } from '../../models/Hotel';
import { HotelConfiguration } from '../../models/HotelConfiguration';
import {
  CallForwardingConfiguration,
  EMERGENCY_PHONE_ALERT_HOTEL_PLACEHOLDER,
  EMERGENCY_PHONE_ALERT_SUMMARY_PLACEHOLDER,
  SAME_DAY_BOOKING_PHONE_ALERT_DEFAULT_HOURS,
  SAME_DAY_BOOKING_PHONE_ALERT_GUEST_PLACEHOLDER,
  SAME_DAY_BOOKING_PHONE_ALERT_ROOM_TYPE_PLACEHOLDER,
} from '../../types/hotelConfiguration';
import { KpiStat, KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { VapiOutboundCallBody } from '../../validators/vapiOutboundCallSchema';
import {
  CallForwardingHelper,
  callForwardingHelper,
} from '../callForwarding/callForwardingHelper';
import {
  VapiOutboundService,
  vapiOutboundService,
} from '../vapi/vapiOutboundService';

dayjs.extend(utc);
dayjs.extend(timezone);

/**
 * What the manager hears when the hotel sets no `message` of its own. The
 * report is said twice: VAPI's voicemail detection can take a greeting for a
 * voicemail and drop a few seconds of the alert before it resumes (seen on a
 * real call), and a manager woken at night may miss the start.
 */
export const DEFAULT_EMERGENCY_ALERT_MESSAGE =
  "This is the AI assistant for {hotel_name}, with an emergency alert. A guest reported: {summary}. They were told to call 911. Again: {summary}. The details are in the hotel's alerts group. Goodbye.";

/**
 * What the manager hears about a same-day booking when the hotel sets no
 * `message` of its own (Gather, Nov 15: "A same-day booking just came in at
 * [hotel] for [guest name], [room type]."). Said twice, like the emergency
 * alert, since voicemail detection can drop a few seconds of the start.
 */
export const DEFAULT_SAME_DAY_BOOKING_ALERT_MESSAGE =
  "This is the AI assistant for {hotel_name}. A same-day booking just came in at {hotel_name} for {guest_name}, {room_type}. Again: a same-day booking for {guest_name}, {room_type}, arriving today. The details are in the hotel's alerts channel. Goodbye.";

/** Read out when the agent sent no summary: the manager is still phoned. */
const NO_SUMMARY = 'an emergency';
/** The guest's report is cut to about this many characters, so the alert stays short. */
export const EMERGENCY_ALERT_SUMMARY_MAX = 280;
/** A guest's name and the booked rooms are cut to about this many characters. */
const GUEST_NAME_MAX = 80;
const ROOMS_BOOKED_MAX = 200;
/** VAPI's limit for `voicemailMessage`, which is the same text as `firstMessage`. */
const VAPI_MESSAGE_MAX = 1000;
/** The call hangs up when it says this, which every alert ends with. */
const END_CALL_PHRASE = 'goodbye';
/**
 * VAPI matches {@link END_CALL_PHRASE} anywhere in what the assistant says, so
 * the guest's report must not contain it.
 */
const END_CALL_WORD = /good[\s-]*bye/gi;
/** A message's closing "Goodbye", which is kept last when the message is cut. */
const CLOSING_GOODBYE = /\s*good[\s-]*bye[\s.!]*$/i;

/**
 * One alert per guest call or booking: a repeat for the same session or
 * booking within this window phones no one.
 */
export const ALERT_REPEAT_WINDOW_MS = 10 * 60 * 1000;
/** A VAPI phone number id found by number is reused for this long. */
const PHONE_NUMBER_ID_TTL_MS = 6 * 60 * 60 * 1000;
/**
 * The guest is hearing the 911 instruction meanwhile, and VAPI answers both
 * requests in well under a second; these bound a slow VAPI.
 */
export const VAPI_LOOKUP_TIMEOUT_MS = 4000;
export const VAPI_CALL_TIMEOUT_MS = 6000;
/** The alert call ends itself once it's read out; this caps one that doesn't. */
export const ALERT_CALL_MAX_SECONDS = 90;
/**
 * Silence after the alert before the call hangs up on its own. Longer than
 * the 4.6 s VAPI's voicemail detection paused the alert on a real call, so a
 * pause after a short "Hello?" can't hang up before the alert is read.
 */
const SILENCE_HANG_UP_SECONDS = 15;

const E164 = /^\+[1-9]\d{6,14}$/;

export enum EmergencyPhoneAlertReason {
  /** The hotel hasn't set `call_forwarding_configuration.emergency_phone_alert.enabled`. */
  NOT_ENABLED = 'not_enabled',
  /** Call forwarding is off, or neither a rule nor `default_phone_number` gives a valid number now. */
  NO_MANAGER_NUMBER = 'no_manager_number',
  /** The number resolved now is the hotel's own AI number, which would phone itself. */
  MANAGER_NUMBER_IS_HOTEL_LINE = 'manager_number_is_hotel_line',
  /**
   * The caller is the hotel's own AI number, which the alert calls come from:
   * an alert that a forwarded line brought back to the agent, which would
   * otherwise phone again on every loop.
   */
  CALLER_IS_HOTEL_LINE = 'caller_is_hotel_line',
  /** VAPI has no phone number matching `hotels.assistant_phone_number` to call from. */
  AI_NUMBER_NOT_IN_VAPI = 'ai_number_not_in_vapi',
  /** VAPI couldn't be read, refused the call, failed or didn't answer in time. */
  CALL_FAILED = 'call_failed',
  /** This call already phoned the manager in the last {@link ALERT_REPEAT_WINDOW_MS}. */
  ALREADY_ALERTED = 'already_alerted',
}

export type EmergencyPhoneAlertResult =
  | {
      success: true;
      alerted: true;
      /** The VAPI call reading out the alert; absent when this call had already alerted. */
      call_id?: string;
      reason?: EmergencyPhoneAlertReason.ALREADY_ALERTED;
    }
  | {
      success: false;
      alerted: false;
      reason: Exclude<
        EmergencyPhoneAlertReason,
        EmergencyPhoneAlertReason.ALREADY_ALERTED
      >;
    };

type FailureReason = Extract<
  EmergencyPhoneAlertResult,
  { success: false }
>['reason'];

/**
 * Why a confirmed booking phoned no one without trying: the usual case, so
 * these count no KPI.
 */
export enum SameDayBookingPhoneAlertSkip {
  /** The hotel hasn't set `call_forwarding_configuration.same_day_booking_phone_alert.enabled`. */
  NOT_ENABLED = 'not_enabled',
  /** No room of the booking checks in today in the hotel's timezone. */
  NOT_SAME_DAY = 'not_same_day',
  /** It is outside the alert's `time_range` (default 12:00-17:00) in the hotel's timezone. */
  OUTSIDE_HOURS = 'outside_hours',
}

export type SameDayBookingPhoneAlertResult =
  | EmergencyPhoneAlertResult
  | { success: false; alerted: false; reason: SameDayBookingPhoneAlertSkip };

/** A room of a confirmed booking, as the same-day alert reads it; a `ReservationDTO` fits. */
export interface SameDayBookingRoom {
  booking_id: string;
  check_in: Date | string;
  room_type?: string | null;
  customer?: { first_name?: string | null; last_name?: string | null } | null;
}

/** What a phone alert is about: its call's name and wording, and its KPIs. */
interface PhoneAlertKind {
  /** In Daisy's log lines. */
  name: 'emergency' | 'same_day_booking';
  /** The transient VAPI assistant's name. */
  callName: string;
  /** What the manager was read, for the assistant's instructions. */
  description: string;
  /** `metadata.source` on the VAPI call. */
  source: string;
  kpiContextName: string;
  placed: KpiStatValue;
  refused: KpiStatValue;
  failed: KpiStatValue;
}

const EMERGENCY_ALERT: PhoneAlertKind = {
  name: 'emergency',
  callName: 'Emergency alert',
  description: 'emergency alert',
  source: 'daisy.emergency_phone_alert',
  kpiContextName: 'EmergencyPhoneAlertService.alertManager',
  placed: KpiStat.EscalationEmergencyPhoneAlertPlaced,
  refused: KpiStat.EscalationEmergencyPhoneAlertRefused,
  failed: KpiStat.EscalationEmergencyPhoneAlertFailed,
};

const SAME_DAY_BOOKING_ALERT: PhoneAlertKind = {
  name: 'same_day_booking',
  callName: 'Same-day booking alert',
  description: 'same-day booking alert',
  source: 'daisy.same_day_booking_phone_alert',
  kpiContextName: 'EmergencyPhoneAlertService.alertSameDayBooking',
  placed: KpiStat.EscalationSameDayBookingPhoneAlertPlaced,
  refused: KpiStat.EscalationSameDayBookingPhoneAlertRefused,
  failed: KpiStat.EscalationSameDayBookingPhoneAlertFailed,
};

/** One call to the manager on duty, whatever it is about. */
interface ManagerAlert {
  kind: PhoneAlertKind;
  /** At most one call per key within {@link ALERT_REPEAT_WINDOW_MS}. */
  key: string;
  /** What the manager hears, ending in "Goodbye". */
  alert: string;
  /** The hotel's configured VAPI phone number id, if any. */
  phoneNumberId?: string | null;
  /** Added to the VAPI call's metadata, to find the call. */
  metadata: Record<string, string>;
}

export interface EmergencyPhoneAlertRequest {
  /** The guest's session: at most one alert per call. */
  sessionId: string;
  /** The caller's number on that session. */
  callerNumber?: string;
  /** What happened and where, as the agent summed it up for the manager. */
  summary?: string;
}

/** Ids, reasons and phone suffixes only, never the summary, a guest's name or a full number. */
type LogContext = Record<string, unknown>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function maskPhoneNumbers(text: string): string {
  return text.replace(/\+?\d[\d\s().-]{5,}(\d{4})/g, '…$1');
}

/**
 * `call_forwarding_configuration`, read defensively: the stored config can be
 * a JSON string, and can be written without the API's validator.
 */
export function callForwardingConfigurationOf(
  configuration: HotelConfiguration | null,
): CallForwardingConfiguration | null {
  const value: unknown = configuration?.call_forwarding_configuration;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as CallForwardingConfiguration;
    } catch {
      return null;
    }
  }
  return value && typeof value === 'object'
    ? (value as CallForwardingConfiguration)
    : null;
}

/**
 * `raw` as it's read out: one plain line of at most `max` characters, cut at a
 * word. A run of 5 or more digits (a phone number, a door or lockbox code) is
 * said as "a number" instead; hotel names and room numbers such as "The 1850"
 * or "room 204" stay. "Goodbye" is said as "bye", since it would hang up the
 * call. Blank: `fallback`.
 */
function spokenText(
  raw: string | null | undefined,
  max: number,
  fallback: string,
): string {
  const plain = String(raw ?? '')
    .replace(/[<>{}[\]]/g, ' ')
    .replace(/\(?\+?\d(?:[\s().-]*\d){4,}\)?/g, 'a number')
    .replace(END_CALL_WORD, 'bye')
    .replace(/\s+/g, ' ')
    .trim();
  const head = plain.slice(0, max + 1);
  const atWord = head.replace(/\s+\S*$/, '');
  const cut =
    plain.length <= max
      ? plain
      : atWord.length <= max
        ? atWord
        : head.slice(0, max);
  const text = cut.replace(/[\s.,;:!?-]+$/, '');
  return text || fallback;
}

/**
 * The guest's report as it's read out ({@link spokenText}), at most
 * {@link EMERGENCY_ALERT_SUMMARY_MAX} characters.
 */
export function emergencyAlertSummary(raw: string | undefined): string {
  return spokenText(raw, EMERGENCY_ALERT_SUMMARY_MAX, NO_SUMMARY);
}

/** `template` with each placeholder replaced, in order. */
function fillPlaceholders(
  template: string,
  values: Array<[placeholder: string, value: string]>,
): string {
  return values.reduce(
    (text, [placeholder, value]) => text.split(placeholder).join(value),
    template,
  );
}

/** The alert as it's read out, from the hotel's `message` or the default, always ending in "Goodbye". */
export function emergencyAlertMessage(
  hotelName: string,
  summary: string | undefined,
  template?: string | null,
): string {
  return endingInGoodbye(
    fillPlaceholders(template?.trim() || DEFAULT_EMERGENCY_ALERT_MESSAGE, [
      [EMERGENCY_PHONE_ALERT_HOTEL_PLACEHOLDER, spokenHotelName(hotelName)],
      [
        EMERGENCY_PHONE_ALERT_SUMMARY_PLACEHOLDER,
        emergencyAlertSummary(summary),
      ],
    ]),
  );
}

/**
 * The booked rooms as they're read out: "King Suite" for one room, "2 rooms,
 * King Suite" for several of one type, "3 rooms: 2 King Suite and 1 Queen"
 * for several types.
 */
export function roomsBooked(
  roomTypes: Array<string | null | undefined>,
): string {
  const counts = new Map<string, number>();
  for (const roomType of roomTypes) {
    const name = String(roomType ?? '').trim();
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const types = [...counts];
  if (roomTypes.length <= 1) return types[0]?.[0] ?? '';
  const rooms = `${roomTypes.length} rooms`;
  if (types.length === 0) return rooms;
  if (types.length === 1 && types[0][1] === roomTypes.length) {
    return `${rooms}, ${types[0][0]}`;
  }
  const each = types.map(([name, count]) => `${count} ${name}`);
  const last = each.pop();
  return `${rooms}: ${each.length ? `${each.join(', ')} and ${last}` : last}`;
}

/**
 * The same-day booking alert as it's read out, from the hotel's `message` or
 * the default, always ending in "Goodbye".
 */
export function sameDayBookingAlertMessage(
  hotelName: string,
  guestName: string | undefined,
  roomTypes: Array<string | null | undefined>,
  template?: string | null,
): string {
  return endingInGoodbye(
    fillPlaceholders(
      template?.trim() || DEFAULT_SAME_DAY_BOOKING_ALERT_MESSAGE,
      [
        [EMERGENCY_PHONE_ALERT_HOTEL_PLACEHOLDER, spokenHotelName(hotelName)],
        [
          SAME_DAY_BOOKING_PHONE_ALERT_GUEST_PLACEHOLDER,
          spokenText(guestName, GUEST_NAME_MAX, 'a guest'),
        ],
        [
          SAME_DAY_BOOKING_PHONE_ALERT_ROOM_TYPE_PLACEHOLDER,
          spokenText(roomsBooked(roomTypes), ROOMS_BOOKED_MAX, 'a room'),
        ],
      ],
    ),
  );
}

function spokenHotelName(hotelName: string): string {
  return (hotelName ?? '').trim() || 'the hotel';
}

/** `filled`, within VAPI's limit and ending in "Goodbye", which hangs up the call. */
function endingInGoodbye(filled: string): string {
  if (
    filled.length <= VAPI_MESSAGE_MAX &&
    filled.toLowerCase().includes(END_CALL_PHRASE)
  ) {
    return filled;
  }
  // Cut to VAPI's limit with "Goodbye" still last, since it hangs up the call.
  const ending = ' Goodbye.';
  return (
    filled
      .replace(CLOSING_GOODBYE, '')
      .slice(0, VAPI_MESSAGE_MAX - ending.length)
      .trimEnd() + ending
  );
}

/**
 * The VAPI outbound call that reads `alert` to the manager: a transient
 * assistant (nothing saved in VAPI) that speaks first and can't be cut off,
 * leaves the same words on voicemail, and hangs up once it has said them.
 * It sends no server messages, so Daisy's webhook never records the call as
 * a guest call on the hotel's number.
 */
function managerAlertCall(params: {
  phoneNumberId: string;
  managerNumber: string;
  hotel: Pick<Hotel, 'id' | 'name'>;
  kind: PhoneAlertKind;
  alert: string;
  metadata: Record<string, string>;
}): VapiOutboundCallBody {
  const { phoneNumberId, managerNumber, hotel, kind, alert, metadata } = params;
  const endCall = { type: 'endCall' };
  return {
    phone_number_id: phoneNumberId,
    customer_number: managerNumber,
    assistant: {
      name: kind.callName,
      firstMessage: alert,
      firstMessageMode: 'assistant-speaks-first',
      firstMessageInterruptionsEnabled: false,
      voicemailDetection: { provider: 'vapi' },
      voicemailMessage: alert,
      endCallPhrases: [END_CALL_PHRASE],
      maxDurationSeconds: ALERT_CALL_MAX_SECONDS,
      backgroundSound: 'off',
      serverMessages: [],
      model: {
        provider: 'openai',
        model: 'gpt-4o-mini',
        temperature: 0,
        messages: [
          {
            role: 'system',
            content: `You are an automated alert line for ${hotel.name}. You have just read this ${kind.description} to the hotel's manager on duty: "${alert}" If they ask you to repeat it, repeat it once, word for word. You know only what is in the alert, and you can't connect them to the guest or take a message. When they have heard it, say goodbye and end the call.`,
          },
        ],
        tools: [endCall],
      },
      voice: { provider: 'vapi', voiceId: 'Elliot' },
      transcriber: { provider: 'deepgram', model: 'nova-3', language: 'en' },
      hooks: [
        {
          on: 'customer.speech.timeout',
          options: {
            timeoutSeconds: SILENCE_HANG_UP_SECONDS,
            triggerMaxCount: 1,
          },
          do: [{ type: 'tool', tool: endCall }],
        },
      ],
      metadata: {
        source: kind.source,
        hotel_id: hotel.id,
        ...metadata,
      },
    },
  };
}

/**
 * Phones the hotel's manager on duty with a short recorded message, for a
 * hotel that turns it on in `call_forwarding_configuration`:
 *
 * - `emergency_phone_alert` (Gather's emergency rule): the agent never
 *   transfers a life-safety caller; it tells them to call 911 and posts the
 *   EMERGENCY handoff, and then {@link alertManager} phones the manager so
 *   they know at once, even overnight.
 * - `same_day_booking_phone_alert` (Gather, Nov 15): a booking for tonight
 *   confirmed in the afternoon is posted in the alerts channel as usual, and
 *   {@link alertSameDayBooking} also phones the manager, who may be out of
 *   the office checking rooms.
 *
 * The manager is whoever a transfer would ring now: the same
 * {@link CallForwardingHelper.resolveForwardingNumber} on the hotel's rules
 * and `default_phone_number`, in the hotel's timezone. The call comes from
 * the hotel's own AI number and only reads out the alert. Nothing here
 * throws: every outcome is a result, and Daisy logs ids, reasons and phone
 * suffixes only.
 */
export class EmergencyPhoneAlertService {
  private readonly phoneNumberIds = new Map<
    string,
    { id: string; expiresAt: number }
  >();
  /** When each alert key last phoned the manager, kept for {@link ALERT_REPEAT_WINDOW_MS}. */
  private readonly recentAlerts = new Map<string, number>();

  constructor(
    private readonly vapi: Pick<
      VapiOutboundService,
      'createOutboundCall' | 'findPhoneNumberId'
    > = vapiOutboundService,
    private readonly forwarding: Pick<
      CallForwardingHelper,
      'resolveForwardingNumber' | 'isTimeInRange'
    > = callForwardingHelper,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async alertManager(
    hotel: Hotel,
    configuration: HotelConfiguration | null,
    request: EmergencyPhoneAlertRequest,
  ): Promise<EmergencyPhoneAlertResult> {
    const kind = EMERGENCY_ALERT;
    const key = `emergency:${request.sessionId}`;
    const context: LogContext = {
      alert: kind.name,
      hotelId: hotel.id,
      sessionId: request.sessionId,
    };
    try {
      const forwardingConfig = callForwardingConfigurationOf(configuration);
      const alertConfig = forwardingConfig?.emergency_phone_alert;
      if (alertConfig?.enabled !== true) {
        return this.refuse(
          hotel,
          kind,
          context,
          EmergencyPhoneAlertReason.NOT_ENABLED,
        );
      }
      // The alert call comes from the hotel's AI number. If the number it rings
      // forwards to the agent, the agent hears the alert as a new emergency
      // call; phoning again from it would loop with no person in it.
      if (isSamePhone(request.callerNumber, hotel.assistant_phone_number)) {
        return this.refuse(
          hotel,
          kind,
          context,
          EmergencyPhoneAlertReason.CALLER_IS_HOTEL_LINE,
        );
      }
      return await this.phoneManager(
        hotel,
        forwardingConfig,
        {
          kind,
          key,
          alert: emergencyAlertMessage(
            hotel.name,
            request.summary,
            alertConfig.message,
          ),
          phoneNumberId: alertConfig.phone_number_id,
          metadata: { session_id: request.sessionId },
        },
        context,
      );
    } catch (error) {
      this.recentAlerts.delete(key);
      return this.fail(
        hotel,
        kind,
        context,
        EmergencyPhoneAlertReason.CALL_FAILED,
        { error: maskPhoneNumbers(errorMessage(error)) },
      );
    }
  }

  /**
   * Called when a booking's "Booking Confirmed" alert is posted: phones the
   * manager on duty when a room of it checks in today and it is within the
   * alert's hours (default 12:00-17:00), both in the hotel's timezone. One
   * call per booking: the main guest (the first room's) and every room
   * arriving today.
   */
  async alertSameDayBooking(
    hotel: Hotel,
    configuration: HotelConfiguration | null,
    rooms: SameDayBookingRoom[],
  ): Promise<SameDayBookingPhoneAlertResult> {
    const forwardingConfig = callForwardingConfigurationOf(configuration);
    const alertConfig = forwardingConfig?.same_day_booking_phone_alert;
    // Every confirmed booking of every hotel comes here, so this logs nothing.
    if (alertConfig?.enabled !== true) {
      return {
        success: false,
        alerted: false,
        reason: SameDayBookingPhoneAlertSkip.NOT_ENABLED,
      };
    }

    const kind = SAME_DAY_BOOKING_ALERT;
    const [main, ...others] = [...rooms].sort((a, b) =>
      String(a.booking_id).localeCompare(String(b.booking_id), undefined, {
        numeric: true,
      }),
    );
    const bookingId = String(main?.booking_id ?? '');
    const key = `same_day_booking:${hotel.id}:${bookingId}`;
    const context: LogContext = {
      alert: kind.name,
      hotelId: hotel.id,
      bookingId,
    };
    try {
      if (!main || !hotel.timezone) {
        return this.skip(context, SameDayBookingPhoneAlertSkip.NOT_SAME_DAY, {
          hasTimezone: Boolean(hotel.timezone),
        });
      }
      const hotelNow = dayjs(this.now()).tz(hotel.timezone);
      const today = hotelNow.format('YYYY-MM-DD');
      const arriving = [main, ...others].filter(
        (room) => dayjs(room.check_in).format('YYYY-MM-DD') === today,
      );
      if (arriving.length === 0) {
        return this.skip(context, SameDayBookingPhoneAlertSkip.NOT_SAME_DAY);
      }
      const hours =
        alertConfig.time_range ?? SAME_DAY_BOOKING_PHONE_ALERT_DEFAULT_HOURS;
      if (
        !this.forwarding.isTimeInRange(
          hotelNow.format('HH:mm'),
          hours.start,
          hours.end,
        )
      ) {
        return this.skip(context, SameDayBookingPhoneAlertSkip.OUTSIDE_HOURS);
      }

      const guestName = [main.customer?.first_name, main.customer?.last_name]
        .map((part) => (part ?? '').trim())
        .filter(Boolean)
        .join(' ');
      return await this.phoneManager(
        hotel,
        forwardingConfig,
        {
          kind,
          key,
          alert: sameDayBookingAlertMessage(
            hotel.name,
            guestName,
            arriving.map((room) => room.room_type),
            alertConfig.message,
          ),
          phoneNumberId: alertConfig.phone_number_id,
          metadata: { booking_id: bookingId },
        },
        context,
      );
    } catch (error) {
      this.recentAlerts.delete(key);
      return this.fail(
        hotel,
        kind,
        context,
        EmergencyPhoneAlertReason.CALL_FAILED,
        { error: maskPhoneNumbers(errorMessage(error)) },
      );
    }
  }

  /**
   * Rings the manager a transfer would ring now with `target.alert`, at most
   * once per `target.key` in {@link ALERT_REPEAT_WINDOW_MS}.
   */
  private async phoneManager(
    hotel: Hotel,
    forwardingConfig: CallForwardingConfiguration | null,
    target: ManagerAlert,
    context: LogContext,
  ): Promise<EmergencyPhoneAlertResult> {
    const { kind, key } = target;
    const now = this.now();
    this.forgetAlertsBefore(now - ALERT_REPEAT_WINDOW_MS);
    if (this.recentAlerts.has(key)) {
      logger.info(
        'EmergencyPhoneAlertService: the manager was already phoned about this',
        context,
      );
      return {
        success: true,
        alerted: true,
        reason: EmergencyPhoneAlertReason.ALREADY_ALERTED,
      };
    }

    const managerNumber = this.managerNumber(forwardingConfig, hotel, context);
    if (!managerNumber) {
      return this.refuse(
        hotel,
        kind,
        context,
        EmergencyPhoneAlertReason.NO_MANAGER_NUMBER,
      );
    }
    if (isSamePhone(managerNumber, hotel.assistant_phone_number)) {
      return this.refuse(
        hotel,
        kind,
        context,
        EmergencyPhoneAlertReason.MANAGER_NUMBER_IS_HOTEL_LINE,
      );
    }

    // Claimed before VAPI is asked, so a second request for the same key
    // while the first is in flight doesn't phone the manager twice.
    this.recentAlerts.set(key, now);
    const configuredId = target.phoneNumberId?.trim();
    let phoneNumberId: string | null;
    try {
      phoneNumberId = configuredId || (await this.aiNumberId(hotel));
    } catch (error) {
      this.recentAlerts.delete(key);
      return this.fail(
        hotel,
        kind,
        context,
        EmergencyPhoneAlertReason.CALL_FAILED,
        {
          step: 'phone_number_lookup',
          error: maskPhoneNumbers(errorMessage(error)),
        },
      );
    }
    if (!phoneNumberId) {
      this.recentAlerts.delete(key);
      return this.fail(
        hotel,
        kind,
        context,
        EmergencyPhoneAlertReason.AI_NUMBER_NOT_IN_VAPI,
        { aiPhoneSuffix: hotel.assistant_phone_number?.slice(-4) },
      );
    }

    let call: unknown;
    try {
      call = await this.vapi.createOutboundCall(
        managerAlertCall({
          phoneNumberId,
          managerNumber,
          hotel,
          kind,
          alert: target.alert,
          metadata: target.metadata,
        }),
        { timeoutMs: VAPI_CALL_TIMEOUT_MS },
      );
    } catch (error) {
      this.recentAlerts.delete(key);
      if (!configuredId) {
        // The id may be stale (the number re-imported in VAPI): look it up again next time.
        this.phoneNumberIds.delete(hotel.assistant_phone_number);
      }
      return this.fail(
        hotel,
        kind,
        context,
        EmergencyPhoneAlertReason.CALL_FAILED,
        {
          step: 'create_call',
          status: (error as { statusCode?: number })?.statusCode,
          error: maskPhoneNumbers(errorMessage(error)),
        },
      );
    }

    const callId = (call as { id?: unknown } | null)?.id;
    logger.info('EmergencyPhoneAlertService: phoning the manager on duty', {
      ...context,
      callId,
      phoneNumberId,
      managerPhoneSuffix: managerNumber.slice(-4),
    });
    this.emitKpi(kind.placed, kind, hotel);
    return typeof callId === 'string'
      ? { success: true, alerted: true, call_id: callId }
      : { success: true, alerted: true };
  }

  /** The number a transfer would ring now, in E.164, or null. */
  private managerNumber(
    config: CallForwardingConfiguration | null,
    hotel: Hotel,
    context: LogContext,
  ): string | null {
    let resolved: string | null;
    try {
      resolved = this.forwarding.resolveForwardingNumber(
        config,
        hotel.timezone,
      );
    } catch (error) {
      logger.error(
        'EmergencyPhoneAlertService: the call forwarding rules could not be read',
        { ...context, error: errorMessage(error) },
      );
      return null;
    }
    const number = (resolved ?? '').trim();
    return E164.test(number) ? number : null;
  }

  /**
   * The VAPI phone number id of the hotel's AI number, looked up by number
   * and cached. Throws when VAPI can't be read.
   */
  private async aiNumberId(hotel: Hotel): Promise<string | null> {
    const key = hotel.assistant_phone_number;
    const cached = this.phoneNumberIds.get(key);
    if (cached && cached.expiresAt > this.now()) {
      return cached.id;
    }
    const id = await this.vapi.findPhoneNumberId(key, {
      timeoutMs: VAPI_LOOKUP_TIMEOUT_MS,
    });
    if (id) {
      this.phoneNumberIds.set(key, {
        id,
        expiresAt: this.now() + PHONE_NUMBER_ID_TTL_MS,
      });
    }
    return id;
  }

  private forgetAlertsBefore(cutoff: number): void {
    for (const [key, at] of this.recentAlerts) {
      if (at <= cutoff) {
        this.recentAlerts.delete(key);
      }
    }
  }

  /** A booking the same-day alert doesn't apply to: logged, but no KPI. */
  private skip(
    context: LogContext,
    reason: SameDayBookingPhoneAlertSkip,
    detail: LogContext = {},
  ): SameDayBookingPhoneAlertResult {
    logger.info('EmergencyPhoneAlertService: no same-day booking call needed', {
      ...context,
      ...detail,
      reason,
    });
    return { success: false, alerted: false, reason };
  }

  private refuse(
    hotel: Hotel,
    kind: PhoneAlertKind,
    context: LogContext,
    reason: FailureReason,
  ): EmergencyPhoneAlertResult {
    logger.info('EmergencyPhoneAlertService: no call placed', {
      ...context,
      reason,
    });
    this.emitKpi(kind.refused, kind, hotel);
    return { success: false, alerted: false, reason };
  }

  private fail(
    hotel: Hotel,
    kind: PhoneAlertKind,
    context: LogContext,
    reason: FailureReason,
    detail: LogContext = {},
  ): EmergencyPhoneAlertResult {
    logger.error(
      'EmergencyPhoneAlertService: the manager is not being phoned',
      {
        ...context,
        ...detail,
        reason,
      },
    );
    this.emitKpi(kind.failed, kind, hotel);
    return { success: false, alerted: false, reason };
  }

  private emitKpi(
    stat: KpiStatValue,
    kind: PhoneAlertKind,
    hotel: Hotel,
  ): void {
    logKpi({
      stat,
      value: 1,
      contextName: kind.kpiContextName,
      clientId: hotel.assistant_phone_number,
    });
  }
}

export const emergencyPhoneAlertService = new EmergencyPhoneAlertService();
