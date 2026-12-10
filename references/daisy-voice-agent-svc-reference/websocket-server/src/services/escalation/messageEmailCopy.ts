import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';

import { SessionType } from '../../dtos/enum/SessionType';
import { Escalation } from '../../models/Escalations';
import { Hotel } from '../../models/Hotel';
import { MessageEmailCopyConfig } from '../../types/hotelConfiguration';
import { SendTemplatedEmailOptions } from '../email/emailService';

dayjs.extend(utc);
dayjs.extend(timezone);

const CHANNEL_LABELS: Partial<Record<string, string>> = {
  [SessionType.CALL]: 'Phone call',
  [SessionType.SMS]: 'Text message',
  [SessionType.CHAT]: 'Chat',
  [SessionType.WEB]: 'Website chat',
};

function receivedAt(now: Date, hotelTimezone: string | undefined): string {
  const format = 'ddd D MMM YYYY, h:mm A';
  try {
    if (hotelTimezone) return dayjs(now).tz(hotelTimezone).format(format);
  } catch {
    // An unknown timezone name falls through to UTC.
  }
  return `${dayjs(now).utc().format(format)} UTC`;
}

/**
 * The email copy of a guest message for the hotel's inbox, or null when the
 * hotel hasn't turned copies on or the message came from an email
 * conversation (already in the hotel's inbox; a copy could loop back in).
 */
export function messageEmailCopy(
  hotel: Pick<Hotel, 'name' | 'timezone'>,
  config: MessageEmailCopyConfig | null | undefined,
  message: Pick<Escalation, 'message' | 'full_name' | 'phone_number'>,
  sessionType: string | undefined,
  now: Date,
): SendTemplatedEmailOptions | null {
  if (!config?.enabled || !config.recipient_email) return null;
  if (sessionType === SessionType.EMAIL) return null;

  const hotelName = hotel.name || 'your hotel';
  const guestName = message.full_name?.trim() || 'Guest';
  const channel = sessionType ? CHANNEL_LABELS[sessionType] : undefined;

  return {
    to: config.recipient_email,
    cc: config.cc_emails?.length ? config.cc_emails : undefined,
    templateName: 'generic-email',
    subject: `New guest message for ${hotelName}: ${guestName}`,
    variables: {
      heading: 'New Guest Message',
      headerColor: '#2c3e50',
      greeting: `Dear ${hotelName} Team,`,
      bodyText:
        'A guest left this message with your Dextr AI assistant. Please follow up with them.',
      detailRows: {
        'Guest Name': guestName,
        Phone: message.phone_number || 'Not given',
        Received: receivedAt(now, hotel.timezone),
        ...(channel && { Channel: channel }),
        Message: message.message,
      },
      closingText:
        'Replies to this email do not reach the guest. Please contact them directly.',
      signoff: 'Best regards,',
      signoffName: 'Dextr AI',
      footerText: 'This is an automated notification from Dextr AI.',
    },
  };
}
