import { isSamePhone } from '../../lockbox/matching/callerMatch';
import { Hotel } from '../../models/Hotel';
import { HotelConfiguration } from '../../models/HotelConfiguration';
import { Country } from '../../types/enums';
import { withTimeoutWithFallback } from '../../utils/async';
import { KpiStat, KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { maskDigits } from '../../utils/maskContact';
import { resolveOutboundSmsNumber } from '../../utils/outboundSmsNumber';
import { hotelService, HotelService } from '../hotel/hotelService';
import {
  hotelConfigurationService,
  HotelConfigurationService,
} from '../hotelConfiguration/hotelConfigurationService';
import { CodeSmsLine, codeSMSTemplate } from '../messaging/messageTemplates';
import smsService, {
  SMSNotificationService,
} from '../notification/smsNotificationService';
import { NotificationSMSContent } from '../notification/types';

const KPI_CONTEXT = 'CodeSmsService.textCodesToCaller';

/** Twilio answers in well under a second; the caller isn't kept waiting longer than this. */
export const CODE_SMS_TIMEOUT_MS = 3000;

/** A code is only texted to a number with the hotel's own country code. */
const COUNTRY_CALLING_CODES: Record<Country, string> = {
  [Country.US]: '1',
  [Country.CA]: '1',
  [Country.UK]: '44',
};

/** Digits after the country code in a full US, Canadian or UK number. */
const NATIONAL_NUMBER_DIGITS = 10;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The caller's number in E.164, when a code may be texted to it: a full
 * number with the hotel's own country code, so never a hidden caller ID's
 * stand-in (+266696687), and none of the hotel's own numbers.
 */
function textableNumber(
  phone: string | undefined,
  hotel: Hotel,
): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  const countryCode = COUNTRY_CALLING_CODES[hotel.country];
  if (
    !countryCode ||
    !digits.startsWith(countryCode) ||
    digits.length !== countryCode.length + NATIONAL_NUMBER_DIGITS
  ) {
    return null;
  }
  const hotelNumbers = [
    hotel.sms_number,
    hotel.assistant_phone_number,
    hotel.internal_phone_number,
  ];
  return hotelNumbers.some((own) => isSamePhone(own, digits))
    ? null
    : `+${digits}`;
}

/**
 * A phone number a PMS holds for a guest, in E.164, when a code may be
 * texted to it ({@link textableNumber}). Staff and booking sites often store
 * it without the country code (`828-555-0123`), or for the UK with the
 * trunk 0 (`07700 900123`); both are read as numbers in the hotel's country.
 */
export function textableGuestNumber(
  phone: string | undefined,
  hotel: Hotel,
): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  const countryCode = COUNTRY_CALLING_CODES[hotel.country];
  if (!countryCode) return null;
  if (digits.length === NATIONAL_NUMBER_DIGITS) {
    return textableNumber(countryCode + digits, hotel);
  }
  if (
    countryCode === COUNTRY_CALLING_CODES[Country.UK] &&
    digits.length === NATIONAL_NUMBER_DIGITS + 1 &&
    digits.startsWith('0')
  ) {
    return textableNumber(countryCode + digits.slice(1), hotel);
  }
  return textableNumber(digits, hotel);
}

/**
 * The hotel's `door_lock_config.code_sms.instructions`, trimmed, for a
 * message with codes; '' when there are none. Read defensively: the stored
 * config can be written without the API's validator.
 */
export function codeSmsInstructions(
  configuration: HotelConfiguration | null | undefined,
): string {
  const instructions = configuration?.door_lock_config?.code_sms?.instructions;
  return typeof instructions === 'string' ? instructions.trim() : '';
}

/** Whether the hotel can send texts: it has a sender number and a Twilio configuration. */
export function hasSmsSetup(
  hotel: Hotel,
  configuration: HotelConfiguration | null | undefined,
): boolean {
  return Boolean(
    resolveOutboundSmsNumber(hotel, configuration) &&
    configuration?.twilio_configuration,
  );
}

/** Door codes as the lines of a code text or email: room and code only. */
export function doorCodeLines(
  doorCodes: { room: string | null; code: string }[],
): CodeSmsLine[] {
  return doorCodes.map((doorCode) => ({
    room: doorCode.room,
    code: doorCode.code,
  }));
}

/**
 * Texts the lockbox or door code(s) a caller was just given on a phone call
 * to the number they're calling from, for hotels with
 * `door_lock_config.code_sms` on, so a guest at the door at night has the
 * code in writing. The code routes have already verified the caller; the
 * text goes nowhere else. `textCodes` is the same text to a number the
 * caller's own service already chose (`DoorCodeDeliveryService`: the mobile
 * on the reservation).
 *
 * Logs carry ids and counts only, never a phone number or code.
 */
export class CodeSmsService {
  constructor(
    private readonly hotels: Pick<HotelService, 'getHotelById'> = hotelService,
    private readonly hotelConfigurations: Pick<
      HotelConfigurationService,
      'getHotelConfigurationByHotelId'
    > = hotelConfigurationService,
    private readonly sms: Pick<
      SMSNotificationService,
      'sendMessage'
    > = smsService,
  ) {}

  /**
   * Undefined when the hotel doesn't text codes, so the agent's result is
   * unchanged. Otherwise true once Twilio accepted the text, false when none
   * was sent: no number to text (`callerPhone` is only a phone call's caller
   * ID), no SMS setup, or Twilio refused or took longer than
   * {@link CODE_SMS_TIMEOUT_MS}. Never throws: the code was already given.
   */
  async textCodesToCaller(
    hotelId: string,
    callerPhone: string | undefined,
    codes: CodeSmsLine[],
  ): Promise<boolean | undefined> {
    let hotel: Hotel;
    let configuration: HotelConfiguration | null;
    try {
      [hotel, configuration] = await Promise.all([
        this.hotels.getHotelById(hotelId),
        this.hotelConfigurations.getHotelConfigurationByHotelId(hotelId),
      ]);
    } catch (error) {
      logger.error('CodeSmsService: could not load the hotel to text a code', {
        hotelId,
        error: errorMessage(error),
      });
      return undefined;
    }

    // Read defensively: the stored config can be written without the API's validator.
    const settings = configuration?.door_lock_config?.code_sms;
    if (settings?.enabled !== true) return undefined;

    const context = { hotelId, codeCount: codes.length };
    const recipient = textableNumber(callerPhone, hotel);
    if (!recipient || codes.length === 0) {
      logger.info(
        'CodeSmsService: code not texted: no caller number it can go to',
        context,
      );
      return false;
    }

    const sent = await this.textCodes(
      hotel,
      configuration,
      recipient,
      codes,
      CODE_SMS_TIMEOUT_MS,
      context,
    );
    if (sent) {
      logger.info('CodeSmsService: code texted to the caller', context);
    }
    this.emitKpi(
      sent ? KpiStat.DoorLockCodeSmsSent : KpiStat.DoorLockCodeSmsFailed,
      hotel.assistant_phone_number,
    );
    return sent;
  }

  /**
   * Texts the code(s) to `recipient` from the hotel's SMS number, with its
   * `code_sms` instructions.
   * True once Twilio accepted the text within `timeoutMs`; false when the
   * hotel has no SMS number or Twilio configuration, or Twilio refused or
   * took longer. Never throws. `context` (ids and counts only) is logged.
   */
  async textCodes(
    hotel: Hotel,
    configuration: HotelConfiguration | null,
    recipient: string,
    codes: CodeSmsLine[],
    timeoutMs: number,
    context: Record<string, unknown>,
  ): Promise<boolean> {
    if (!hasSmsSetup(hotel, configuration)) {
      logger.warn(
        'CodeSmsService: code not texted: the hotel has no SMS number or Twilio configuration',
        context,
      );
      return false;
    }
    const senderNumber = resolveOutboundSmsNumber(hotel, configuration);
    const content: NotificationSMSContent = {
      message: codeSMSTemplate(
        hotel.name,
        codes,
        codeSmsInstructions(configuration),
        configuration?.sms_agent_enabled === true,
      ),
      from: senderNumber,
      twilioConfiguration: configuration?.twilio_configuration,
    };
    try {
      return await withTimeoutWithFallback(
        () => this.sms.sendMessage({ recipient, content }).then(() => true),
        timeoutMs,
        false,
        () =>
          logger.warn(
            'CodeSmsService: Twilio did not answer in time, so the agent is told the code was not texted',
            context,
          ),
      );
    } catch (error) {
      logger.error('CodeSmsService: could not text the code', {
        ...context,
        // Twilio's error can quote the number texted.
        error: maskDigits(errorMessage(error)),
      });
      return false;
    }
  }

  private emitKpi(stat: KpiStatValue, clientId: string): void {
    logKpi({ stat, value: 1, contextName: KPI_CONTEXT, clientId });
  }
}

export const codeSmsService = new CodeSmsService();
