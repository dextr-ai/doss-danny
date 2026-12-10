import config from '../config';
import { HotelConfiguration } from '../models/HotelConfiguration';

/**
 * Sender number for every SMS Daisy sends through Twilio: the shared
 * DEFAULT_SMS_NUMBER for hotels with use_default_sms_number on (their own
 * sms_number does not work), else the hotel's own sms_number. The message is
 * still sent with the hotel's twilio_configuration, so DEFAULT_SMS_NUMBER must
 * belong to that Twilio account.
 */
export function resolveOutboundSmsNumber(
  hotel: { sms_number?: string | null },
  hotelConfig:
    | Pick<HotelConfiguration, 'use_default_sms_number'>
    | null
    | undefined,
): string {
  if (hotelConfig?.use_default_sms_number && config.DEFAULT_SMS_NUMBER) {
    return config.DEFAULT_SMS_NUMBER;
  }
  return hotel.sms_number ?? '';
}
