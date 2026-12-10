import { isSamePhone } from '../../lockbox/matching/callerMatch';
import { Hotel } from '../../models/Hotel';
import { HotelConfiguration } from '../../models/HotelConfiguration';
import { CallForwardingConfiguration } from '../../types/hotelConfiguration';
import { withTimeoutWithFallback } from '../../utils/async';
import { KpiStat, KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { resolveOutboundSmsNumber } from '../../utils/outboundSmsNumber';
import { hotelService, HotelService } from '../hotel/hotelService';
import {
  hotelConfigurationService,
  HotelConfigurationService,
} from '../hotelConfiguration/hotelConfigurationService';
import {
  BusinessInquiryDetails,
  businessInquirySMSTemplate,
} from '../messaging/messageTemplates';
import smsService, {
  SMSNotificationService,
} from '../notification/smsNotificationService';
import { NotificationSMSContent } from '../notification/types';

const KPI_CONTEXT = 'BusinessInquirySmsService.textStaff';

/** Each staff text gets this long; the caller isn't kept waiting longer. */
export const BUSINESS_INQUIRY_SMS_TIMEOUT_MS = 3000;

const E164 = /^\+[1-9]\d{1,14}$/;

/**
 * `not_enabled`: the hotel doesn't text business inquiries. Otherwise whether
 * Twilio accepted the text for every configured number, some, or none.
 */
export type BusinessInquirySmsStatus =
  | 'not_enabled'
  | 'sent'
  | 'partially_sent'
  | 'not_sent';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function forwardingConfiguration(
  configuration: HotelConfiguration | null,
): CallForwardingConfiguration | null {
  const stored = configuration?.call_forwarding_configuration as
    | CallForwardingConfiguration
    | string
    | null
    | undefined;
  return (typeof stored === 'string' ? JSON.parse(stored) : stored) ?? null;
}

/**
 * The configured staff numbers that can be texted: E.164, each once, and none
 * of the hotel's own numbers (a text to itself would reach the hotel's text agent).
 */
function staffNumbers(to: unknown, hotel: Hotel): string[] {
  if (!Array.isArray(to)) return [];
  const own = [
    hotel.sms_number,
    hotel.assistant_phone_number,
    hotel.internal_phone_number,
  ];
  const numbers = to
    .filter((n): n is string => typeof n === 'string')
    .map((n) => n.trim())
    .filter((n) => E164.test(n))
    .filter((n) => !own.some((mine) => isSamePhone(mine, n)));
  return [...new Set(numbers)];
}

/**
 * Texts a short summary of a business inquiry (partnership, vendor,
 * sponsorship, advertising) to the staff numbers in the hotel's
 * `call_forwarding_configuration.business_inquiry_sms`, from the hotel's own
 * SMS number. The escalation itself is saved and posted to the hotel's chat by
 * `EscalationService.handleEscalation`, whatever happens here.
 *
 * Logs carry ids and counts only, never a phone number or what the caller said.
 */
export class BusinessInquirySmsService {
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

  /** Never throws: a failed text must not fail the agent's tool call. */
  async textStaff(
    hotelId: string | undefined,
    details: BusinessInquiryDetails,
  ): Promise<BusinessInquirySmsStatus> {
    try {
      return await this.send(hotelId, details);
    } catch (error) {
      logger.error('BusinessInquirySmsService: could not text the inquiry', {
        hotelId,
        error: errorMessage(error).replace(/\d{4,}/g, '[digits]'),
      });
      return 'not_sent';
    }
  }

  private async send(
    hotelId: string | undefined,
    details: BusinessInquiryDetails,
  ): Promise<BusinessInquirySmsStatus> {
    if (!hotelId) {
      logger.error('BusinessInquirySmsService: no hotel on the request');
      return 'not_sent';
    }
    const [hotel, configuration] = await Promise.all([
      this.hotels.getHotelById(hotelId),
      this.hotelConfigurations.getHotelConfigurationByHotelId(hotelId),
    ]);

    // Read defensively: the stored config can be written without the API's validator.
    const settings =
      forwardingConfiguration(configuration)?.business_inquiry_sms;
    if (settings?.enabled !== true) return 'not_enabled';

    const recipients = staffNumbers(settings.to, hotel);
    const context = { hotelId, recipientCount: recipients.length };
    if (recipients.length === 0) {
      logger.warn(
        'BusinessInquirySmsService: inquiry not texted: no usable staff number in business_inquiry_sms.to',
        context,
      );
      this.emitKpi(
        KpiStat.EscalationBusinessInquirySmsFailed,
        hotel.assistant_phone_number,
      );
      return 'not_sent';
    }

    const twilioConfiguration = configuration?.twilio_configuration;
    const senderNumber = resolveOutboundSmsNumber(hotel, configuration);
    if (!senderNumber || !twilioConfiguration) {
      logger.warn(
        'BusinessInquirySmsService: inquiry not texted: the hotel has no SMS number or Twilio configuration',
        context,
      );
      recipients.forEach(() =>
        this.emitKpi(
          KpiStat.EscalationBusinessInquirySmsFailed,
          hotel.assistant_phone_number,
        ),
      );
      return 'not_sent';
    }

    // Not recorded in the caller's conversation (smsEvents): it goes to staff, not the guest.
    const content: NotificationSMSContent = {
      message: businessInquirySMSTemplate(hotel.name, details),
      from: senderNumber,
      twilioConfiguration,
    };
    const results = await Promise.all(
      recipients.map((recipient) => this.sendOne(recipient, content, context)),
    );

    const sentCount = results.filter(Boolean).length;
    results.forEach((sent) =>
      this.emitKpi(
        sent
          ? KpiStat.EscalationBusinessInquirySmsSent
          : KpiStat.EscalationBusinessInquirySmsFailed,
        hotel.assistant_phone_number,
      ),
    );
    logger.info('BusinessInquirySmsService: inquiry texted to staff', {
      ...context,
      sentCount,
    });
    if (sentCount === recipients.length) return 'sent';
    return sentCount === 0 ? 'not_sent' : 'partially_sent';
  }

  private async sendOne(
    recipient: string,
    content: NotificationSMSContent,
    context: Record<string, unknown>,
  ): Promise<boolean> {
    try {
      return await withTimeoutWithFallback(
        () => this.sms.sendMessage({ recipient, content }).then(() => true),
        BUSINESS_INQUIRY_SMS_TIMEOUT_MS,
        false,
        () =>
          logger.warn(
            'BusinessInquirySmsService: Twilio did not answer in time',
            context,
          ),
      );
    } catch (error) {
      logger.error('BusinessInquirySmsService: Twilio refused a staff text', {
        ...context,
        // Twilio's error can quote the number texted.
        error: errorMessage(error).replace(/\d{4,}/g, '[digits]'),
      });
      return false;
    }
  }

  private emitKpi(stat: KpiStatValue, clientId: string): void {
    logKpi({ stat, value: 1, contextName: KPI_CONTEXT, clientId });
  }
}

export const businessInquirySmsService = new BusinessInquirySmsService();
