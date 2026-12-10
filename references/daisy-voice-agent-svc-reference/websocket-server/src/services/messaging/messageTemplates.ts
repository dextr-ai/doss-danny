import { GuestVerificationPurpose } from '../../dtos/enum/GuestVerificationPurpose';
import { PaymentStatus } from '../../dtos/enum/PaymentStatus';
import { Reservation } from '../../dtos/Reservation';
import { NoDataError } from '../../errors/NoDataError';
import { DiscountType } from '../../types/discount';
import { Country } from '../../types/enums';
import {
  formatCurrencyAmount,
  formatDateYYYYMMDD,
  formatPhoneNumber,
} from '../../utils/helper';
import { escapeHtml } from '../../utils/stringFormatter';

export function bookingLinkSMSTemplate(
  hotelName: string,
  bookingLink: string,
): string {
  return (
    `Thank you for choosing ${hotelName}!\n` +
    `To complete your reservation, please use this link: ${bookingLink}\n` +
    `You can review the details, add additional rooms if needed, and complete your payment.\n` +
    `We look forward to welcoming you soon!`
  );
}

export function reviewLinkSMSTemplate(
  hotelName: string,
  reviewLink: string,
  timeoutMins: number,
  hotelPhoneNumber: string,
  hotelCountry: Country,
  smsAgentEnabled = false,
): string {
  const formattedPhoneNumber = hotelPhoneNumber
    ? formatPhoneNumber(hotelPhoneNumber, hotelCountry)
    : '';
  const automatedNote = smsAgentEnabled
    ? ''
    : 'Please note: this is an automated message — please do not reply.' +
      (formattedPhoneNumber
        ? ` If you need any assistance, kindly give us a call at ${formattedPhoneNumber}.`
        : '') +
      '\n';
  return (
    `Thank you for choosing ${hotelName}!\n` +
    `To confirm your reservation, please review and submit your details here: ${reviewLink} .\n` +
    `This link will expire in ${timeoutMins} minutes.\n` +
    automatedNote +
    `We look forward to welcoming you soon!`
  );
}

export function paymentLinkSMSTemplate(
  hotelName: string,
  url: string,
  timeoutMins: number,
  hotelPhoneNumber: string,
  hotelCountry: Country,
  smsAgentEnabled = false,
): string {
  const formattedPhoneNumber = formatPhoneNumber(
    hotelPhoneNumber,
    hotelCountry,
  );
  const automatedNote = smsAgentEnabled
    ? ''
    : `Please note: this is an automated message — please do not reply. If you need any assistance, kindly give us a call at ${formattedPhoneNumber}.\n`;
  return (
    `Thank you for choosing ${hotelName}!\n` +
    `To confirm your reservation, please complete your payment here: ${url} .\n` +
    `This link will expire in ${timeoutMins} minutes, and without payment the reservation will be cancelled.\n` +
    automatedNote +
    `We look forward to welcoming you soon!`
  );
}

export function followupPaymentLinkSMSTemplate(
  hotelName: string,
  url: string,
  timeoutMins: number,
): string {
  return (
    `Hi there, this is the reservation team at ${hotelName}. Anything further we can help with?\n\n` +
    `Btw, for your dates, I'm holding your room here for the next ${timeoutMins} mins: ${url} .\n\n` +
    `Feel free to let me know if there's anything else you need\n\n` +
    `-Danny`
  );
}

export function paymentLinkEmailTemplate(
  firstName: string,
  hotelName: string,
  url: string,
  timeoutMins: number,
): string {
  return [
    `Hello ${firstName},`,
    `Thank you for choosing ${hotelName}!`,
    `To confirm your reservation, please complete your payment here: <a href="${url}">Complete Payment</a>.`,
    `The link will expire in ${timeoutMins} minutes, and without payment the reservation will be cancelled.`,
    `We look forward to welcoming you soon!`,
  ].join('<br/>');
}

export function paymentReminderSMSTemplate(
  firstName: string,
  hotelName: string,
  url: string,
  minutesLeft: number,
  hotelPhoneNumber: string,
  hotelCountry: Country,
  reminderNumber = 1,
  smsAgentEnabled = false,
): string {
  const formattedPhoneNumber = formatPhoneNumber(
    hotelPhoneNumber,
    hotelCountry,
  );
  const automatedNote = smsAgentEnabled
    ? ''
    : `Please note: this is an automated message — please do not reply. If you need any assistance, kindly give us a call at ${formattedPhoneNumber}.\n`;
  if (reminderNumber === 1) {
    return (
      `Hi ${firstName}, a gentle reminder that you have [${minutesLeft} mins] to secure your reservation by completing the payment on ${url} .\n` +
      `Without payment, the reservation will be cancelled and released for others to book.\n` +
      automatedNote
    );
  }
  return (
    `Hi ${firstName}, this is your final reminder to complete your payment to secure your reservation at ${hotelName}. The link shared above expires in [${minutesLeft} mins].\n` +
    automatedNote +
    `Cheers`
  );
}

export function reservationCancelledDueToPaymentExpirationSMSTemplate(
  firstName: string,
  hotelName: string,
  hotelPhoneNumber: string,
  hotelCountry: Country,
  smsAgentEnabled = false,
): string {
  const formattedPhoneNumber = formatPhoneNumber(
    hotelPhoneNumber,
    hotelCountry,
  );
  const automatedNote = smsAgentEnabled
    ? ''
    : `This is an automated message — please do not reply.\n`;
  return (
    `Hi ${firstName}, this is ${hotelName}.\n` +
    `The payment link for your reservation has expired, and your booking has been cancelled because we did not receive your payment.\n` +
    `If you would still like to stay with us, please call us at ${formattedPhoneNumber} and we'll be happy to assist you with a new reservation.\n` +
    automatedNote +
    `Thank you.`
  );
}

export function reservationCancelledByUserSMSTemplate(
  firstName: string,
  hotelName: string,
  hotelPhoneNumber: string,
  hotelCountry: Country,
  smsAgentEnabled = false,
): string {
  const formattedPhoneNumber = formatPhoneNumber(
    hotelPhoneNumber,
    hotelCountry,
  );
  const automatedNote = smsAgentEnabled
    ? ''
    : `Please note: this is an automated message — please do not reply. If you need any assistance, kindly give us a call at ${formattedPhoneNumber}.\n`;
  return (
    `Hi ${firstName}, this is ${hotelName}.\n` +
    `Your reservation has been cancelled as per your request.\n` +
    `We're sorry to miss the chance to host you this time, and we hope to welcome you on a future stay.\n` +
    automatedNote
  );
}

export function reservationCancelledByDashboardSMSTemplate(
  firstName: string,
  hotelName: string,
  hotelPhoneNumber: string,
  hotelCountry: Country,
  smsAgentEnabled = false,
): string {
  const formattedPhoneNumber = formatPhoneNumber(
    hotelPhoneNumber,
    hotelCountry,
  );
  const automatedNote = smsAgentEnabled
    ? ''
    : `Please note: this is an automated message — please do not reply. If you need any assistance, kindly give us a call at ${formattedPhoneNumber}.\n`;
  return (
    `Hi ${firstName}, this is ${hotelName}.\n` +
    `Your reservation has been cancelled.\n` +
    `If you have any questions or would like to rebook, please contact us at ${formattedPhoneNumber}.\n` +
    automatedNote
  );
}

/**
 * One cancellation SMS for a multi-room reservation cancelled outside the
 * guest's request (dashboard or PMS), listing every room that was cancelled
 * so the guest gets a single message instead of one per room.
 */
export function multiRoomReservationCancelledByDashboardSMSTemplate(
  firstName: string,
  hotelName: string,
  hotelPhoneNumber: string,
  hotelCountry: Country,
  cancelledRooms: Pick<
    Reservation,
    'booking_id' | 'room_type' | 'check_in' | 'check_out'
  >[],
  smsAgentEnabled = false,
): string {
  const formattedPhoneNumber = formatPhoneNumber(
    hotelPhoneNumber,
    hotelCountry,
  );
  const automatedNote = smsAgentEnabled
    ? ''
    : `Please note: this is an automated message — please do not reply. If you need any assistance, kindly give us a call at ${formattedPhoneNumber}.\n`;
  // Room rows share one booking ID with a per-room suffix (BK123_1, BK123_2).
  const bookingId = cancelledRooms[0]?.booking_id?.replace(/_\d+$/, '');
  const bookingIdText = bookingId ? ` (booking ID ${bookingId})` : '';
  const roomCount = cancelledRooms.length;
  const roomLines = cancelledRooms
    .map((room) => {
      const dates =
        room.check_in && room.check_out
          ? `, ${formatDateYYYYMMDD(new Date(room.check_in))} to ${formatDateYYYYMMDD(new Date(room.check_out))}`
          : '';
      return `- ${room.room_type || 'Room'}${dates}\n`;
    })
    .join('');
  return (
    `Hi ${firstName}, this is ${hotelName}.\n` +
    `Your reservation${bookingIdText} has been cancelled. ${roomCount === 1 ? 'This room was' : `These ${roomCount} rooms were`} cancelled:\n` +
    roomLines +
    `If you have any questions or would like to rebook, please contact us at ${formattedPhoneNumber}.\n` +
    automatedNote
  );
}

export function discountSMSTemplate(
  hotelName: string,
  hotelPhoneNumber: string,
  discountType: DiscountType,
  discountValue: number,
  expiryDays: number,
  hotelCountry: Country,
  currency: string,
  smsAgentEnabled = false,
): string {
  const discountText =
    discountType === DiscountType.FLAT
      ? formatCurrencyAmount(currency, discountValue)
      : `${discountValue}%`;
  const formattedPhoneNumber = formatPhoneNumber(
    hotelPhoneNumber,
    hotelCountry,
  );
  const expiryHours = expiryDays * 24;
  const automatedNote = smsAgentEnabled
    ? ''
    : `\n\nThis is an automated message — please do not reply.`;
  return (
    `Hey there - this is ${hotelName} reaching out, in case we didn't meet your requirements for your stay.\n` +
    `Just to let you know, if you had issues with our room pricing, we're happy to provide a ${discountText} discount if you call us back within ${expiryHours} hours of this message.\n` +
    `If interested, please only use this number to give us a call back on ${formattedPhoneNumber}.\n` +
    `Note that we cannot offer a discount if you use a different number from this one to make a booking.\n` +
    `We look forward to welcoming you!` +
    automatedNote
  );
}

export function paymentSuccessSMSTemplate(
  checkIn: string,
  checkOut: string,
  customerEmail: string,
  amount: number,
  currency: string,
  bookingId?: string,
): string {
  const bookingIdText = bookingId ? ` Your booking ID is ${bookingId}.` : '';
  return `You're all set! We've received your ${formatCurrencyAmount(currency, amount)} advance and your ${checkIn} to ${checkOut} booking is confirmed.${bookingIdText} Confirmation sent to ${customerEmail ? customerEmail : 'your email'}.\nSee you soon!`;
}

export function bookingConfirmedSMSTemplate(
  checkIn: string,
  checkOut: string,
  customerEmail: string,
  bookingId?: string,
): string {
  const bookingIdText = bookingId ? ` Your booking ID is ${bookingId}.` : '';
  return `You're all set! Your ${checkIn} to ${checkOut} booking is confirmed.${bookingIdText} Confirmation sent to ${customerEmail ? customerEmail : 'your email'}.\nSee you soon!`;
}

export function bookingPartlyConfirmedSMSTemplate(
  checkIn: string,
  checkOut: string,
  customerEmail: string,
  failedRoomCount: number,
  totalRoomCount: number,
  bookingId?: string,
): string {
  const bookingIdText = bookingId ? ` Your booking ID is ${bookingId}.` : '';
  return `Your ${checkIn} to ${checkOut} booking is only partly confirmed: ${failedRoomCount} of your ${totalRoomCount} rooms could not be booked.${bookingIdText} Confirmation of the booked rooms sent to ${customerEmail ? customerEmail : 'your email'}.\nPlease try again from your booking link, or contact the property.`;
}

export function guestChargedSMSTemplate(
  firstName: string,
  hotelName: string,
  amount: number,
  currency: string,
  hotelPhoneNumber: string,
  hotelCountry: Country,
  reason?: string,
  smsAgentEnabled = false,
): string {
  const formattedPhoneNumber = formatPhoneNumber(
    hotelPhoneNumber,
    hotelCountry,
  );
  const reasonText = reason ? ` for ${reason}` : '';
  const automatedNote = smsAgentEnabled
    ? ''
    : `Please note: this is an automated message — please do not reply.\n`;
  return (
    `Hi ${firstName}, this is ${hotelName}.\n` +
    `We have charged ${formatCurrencyAmount(currency, amount)}${reasonText} to your payment method.\n` +
    `If you have any questions or concerns, please contact us at ${formattedPhoneNumber}.\n` +
    automatedNote +
    `Thank you.`
  );
}

export function guestAutoChargedSMSTemplate(
  amount: number,
  reservation: Reservation,
): string {
  if (!reservation.hotel) {
    throw new NoDataError(
      `guestAutoChargedSMSTemplate: No hotel found for reservation ${reservation.id}`,
    );
  }
  const firstName = reservation.customer.first_name || 'Guest';
  const hotelName = reservation.hotel.name || '';
  const currency = reservation.hotel.currency || '';
  const checkInDate = reservation.check_in
    ? reservation.check_in.toDateString()
    : '';
  const checkOutDate = reservation.check_out
    ? reservation.check_out.toDateString()
    : '';
  const adults = reservation.num_adults || 0;
  const children = reservation.num_children || 0;
  const pets = reservation.num_pets || 0;
  const roomType = reservation.room_type || '';

  return (
    `Hi ${firstName},\n` +
    `we've processed your remaining balance of ${formatCurrencyAmount(currency, amount)} for your stay at ${hotelName}. Looking forward to welcoming you!\n` +
    `Reservation Details:\n` +
    `Dates: ${checkInDate} - ${checkOutDate}\n` +
    `RoomType: ${roomType}\n` +
    `Guests - ${adults} Adults, ${children ? `${children} Children` : ''}, ${pets ? `${pets} Pets` : ''}\n` +
    `You're all set! We look forward to welcoming you.`
  );
}

export function guestRefundedSMSTemplate(
  firstName: string,
  hotelName: string,
  amount: number,
  currency: string,
  hotelPhoneNumber: string,
  hotelCountry: Country,
  reason?: string,
  smsAgentEnabled = false,
): string {
  const formattedPhoneNumber = formatPhoneNumber(
    hotelPhoneNumber,
    hotelCountry,
  );
  const reasonText = reason ? ` for ${reason}` : '';
  const automatedNote = smsAgentEnabled
    ? ''
    : `Please note: this is an automated message — please do not reply.\n`;
  return (
    `Hi ${firstName}, this is ${hotelName}.\n` +
    `We have processed a refund of ${formatCurrencyAmount(currency, amount)}${reasonText} to your payment method.\n` +
    `Please allow 5-10 business days for the refund to appear in your account.\n` +
    `If you have any questions, please contact us at ${formattedPhoneNumber}.\n` +
    automatedNote +
    `Thank you.`
  );
}

export function reservationModifiedRefundTelegramTemplate(
  reservation: Reservation,
  refundAmount: number | null,
  newCheckIn: string,
  newCheckOut: string,
): string {
  const guestName =
    `${reservation.customer.first_name || ''} ${reservation.customer.last_name || ''}`.trim() ||
    'Guest';
  const bookingId =
    reservation.external_public_id ||
    reservation.external_id ||
    reservation.booking_id ||
    '';
  const originalCheckIn = formatDateYYYYMMDD(reservation.check_in);
  const originalCheckOut = formatDateYYYYMMDD(reservation.check_out);
  const modifiedCheckIn = newCheckIn;
  const modifiedCheckOut = newCheckOut;
  const currency = reservation.hotel?.currency || '';

  const escapeMarkdownV2 = (text: string): string => {
    return text.replace(/([_*\[\]()~`>#+\-=|{}.!])/g, '\\$1');
  };

  const refundLine =
    refundAmount != null
      ? `  • Refund Amount\\: ${escapeMarkdownV2(formatCurrencyAmount(currency, refundAmount))}\n`
      : `  • Refund Amount\\: To be determined\n`;

  return (
    `*Reservation Modified \\- Review Refund Eligibility*\n\n` +
    `*Guest\\:* ${escapeMarkdownV2(guestName)}\n` +
    `*Booking ID\\:* ${escapeMarkdownV2(bookingId)}\n` +
    `*Modification Details\\:*\n` +
    `  • Previous Dates\\: ${escapeMarkdownV2(String(originalCheckIn))} \\-\\> ${escapeMarkdownV2(String(originalCheckOut))}\n` +
    `  • New Dates\\: ${escapeMarkdownV2(String(modifiedCheckIn))} \\-\\> ${escapeMarkdownV2(String(modifiedCheckOut))}\n` +
    refundLine +
    `\n*Next Steps\\:*\n` +
    `Open Dextr Dashboard to review the modified booking and process the refund\\.`
  );
}

export function reservationModifiedPaymentTelegramTemplate(
  reservation: Reservation,
  additionalAmount: number,
  newCheckIn: string,
  newCheckOut: string,
  newDateBreakdown: Array<{
    date: string;
    room_type: string;
    rate_code: string;
    amount: number;
    currency: string;
  }> = [],
): string {
  const guestName =
    `${reservation.customer.first_name || ''} ${reservation.customer.last_name || ''}`.trim() ||
    'Guest';
  const bookingId =
    reservation.external_public_id ||
    reservation.external_id ||
    reservation.booking_id ||
    '';
  const originalCheckIn = formatDateYYYYMMDD(reservation.check_in);
  const originalCheckOut = formatDateYYYYMMDD(reservation.check_out);
  const modifiedCheckIn = newCheckIn;
  const modifiedCheckOut = newCheckOut;
  const currency = reservation.hotel?.currency || '';

  const escapeMarkdownV2 = (text: string): string => {
    return text.replace(/([_*\[\]()~`>#+\-=|{}.!])/g, '\\$1');
  };

  const dateBreakdownLines =
    newDateBreakdown.length > 0
      ? `\n*Additional Nights Breakdown\\:*\n` +
        newDateBreakdown
          .map(
            (entry) =>
              `  • ${escapeMarkdownV2(entry.date)} \\| ${escapeMarkdownV2(entry.room_type)} \\| ${escapeMarkdownV2(entry.rate_code)} \\| ${escapeMarkdownV2(formatCurrencyAmount(entry.currency, entry.amount))}`,
          )
          .join('\n') +
        '\n'
      : '';

  return (
    `*Reservation Modified \\- Payment Collection Required*\n\n` +
    `*Guest\\:* ${escapeMarkdownV2(guestName)}\n` +
    `*Booking ID\\:* ${escapeMarkdownV2(bookingId)}\n` +
    `*Modification Details\\:*\n` +
    `  • Previous Dates\\: ${escapeMarkdownV2(String(originalCheckIn))} \\-\\> ${escapeMarkdownV2(String(originalCheckOut))}\n` +
    `  • New Dates\\: ${escapeMarkdownV2(String(modifiedCheckIn))} \\-\\> ${escapeMarkdownV2(String(modifiedCheckOut))}\n` +
    `  • Additional Amount\\: ${escapeMarkdownV2(formatCurrencyAmount(currency, additionalAmount))}\n` +
    dateBreakdownLines +
    `\n*Next Steps\\:*\n` +
    `Collect the additional payment from the guest at the property\\.`
  );
}

export function reservationModifiedRoomChangeTelegramTemplate(
  reservation: Reservation,
  newRoomTypeName: string,
  newCheckIn: string,
  newCheckOut: string,
  newRoomTotalAmount: number,
): string {
  const guestName =
    `${reservation.customer.first_name || ''} ${reservation.customer.last_name || ''}`.trim() ||
    'Guest';
  const bookingId =
    reservation.external_public_id ||
    reservation.external_id ||
    reservation.booking_id ||
    '';
  const originalCheckIn = formatDateYYYYMMDD(reservation.check_in);
  const originalCheckOut = formatDateYYYYMMDD(reservation.check_out);
  const modifiedCheckIn = newCheckIn;
  const modifiedCheckOut = newCheckOut;
  const currency = reservation.hotel?.currency || '';

  const escapeMarkdownV2 = (text: string): string => {
    return text.replace(/([_*\[\]()~`>#+\-=|{}.!])/g, '\\$1');
  };

  return (
    `*Reservation Modified \\- Room Change*\n\n` +
    `*Guest\\:* ${escapeMarkdownV2(guestName)}\n` +
    `*Booking ID\\:* ${escapeMarkdownV2(bookingId)}\n` +
    `*Modification Details\\:*\n` +
    `  • Previous Dates\\: ${escapeMarkdownV2(String(originalCheckIn))} \\-\\> ${escapeMarkdownV2(String(originalCheckOut))}\n` +
    `  • New Dates\\: ${escapeMarkdownV2(String(modifiedCheckIn))} \\-\\> ${escapeMarkdownV2(String(modifiedCheckOut))}\n` +
    `  • New Room\\: ${escapeMarkdownV2(newRoomTypeName)}\n` +
    `  • New Room Total\\: ${escapeMarkdownV2(formatCurrencyAmount(currency, newRoomTotalAmount))}\n` +
    `\n*Note\:* The amount shown is the total for the new room, not the payment delta\. Any additional payment or refund should be settled at the property\.`
  );
}

export function bookingCancelledReviewRefundTelegramTemplate(
  reservation: Reservation,
): string {
  const guestName =
    `${reservation.customer.first_name || ''} ${reservation.customer.last_name || ''}`.trim() ||
    'Guest';
  const bookingId =
    reservation.external_public_id ||
    reservation.external_id ||
    reservation.booking_id ||
    '';
  const bookedOn = reservation.created_at
    ? formatDateYYYYMMDD(reservation.created_at)
    : 'N/A';
  const checkInDate = formatDateYYYYMMDD(reservation.check_in);
  const checkOutDate = formatDateYYYYMMDD(reservation.check_out);
  const amountCollected =
    reservation.payments?.reduce(
      (sum, payment) =>
        [
          PaymentStatus.COMPLETED,
          PaymentStatus.REFUNDED,
          PaymentStatus.REFUND_FAILED,
        ].includes(payment.payment_status)
          ? sum + (Number(payment.amount_charged) ?? 0)
          : sum,
      0,
    ) ?? 0;
  const currency = reservation.hotel?.currency || '';

  // Escape special characters for Telegram MarkdownV2
  const escapeMarkdownV2 = (text: string): string => {
    return text.replace(/([_*\[\]()~`>#+\-=|{}.!])/g, '\\$1');
  };

  return (
    `*Booking Cancelled \\- Review Refund Eligibility*\n\n` +
    `*Guest\\:* ${escapeMarkdownV2(guestName)}\n` +
    `*Booking ID\\:* ${escapeMarkdownV2(bookingId)}\n` +
    `*Booking Details\\:*\n` +
    `  • Booked On\\: ${escapeMarkdownV2(bookedOn)}\n` +
    `  • Dates\\: ${escapeMarkdownV2(String(checkInDate))} \\-\\> ${escapeMarkdownV2(String(checkOutDate))}\n` +
    `  • Amount Collected\\: ${escapeMarkdownV2(formatCurrencyAmount(currency, amountCollected))}\n\n` +
    `*Next Steps\\:*\n` +
    `Open Dextr Dashboard to review cancelled booking and process refund if applicable\\.`
  );
}

export function externalDirectBookingCancelledReviewRefundTelegramTemplate(
  reservation: Reservation,
): string {
  const guestName =
    `${reservation.customer.first_name || ''} ${reservation.customer.last_name || ''}`.trim() ||
    'Guest';
  const bookingId =
    reservation.external_public_id ||
    reservation.external_id ||
    reservation.booking_id ||
    '';
  const bookedOn = reservation.created_at
    ? formatDateYYYYMMDD(reservation.created_at)
    : 'N/A';
  const checkInDate = formatDateYYYYMMDD(reservation.check_in);
  const checkOutDate = formatDateYYYYMMDD(reservation.check_out);

  const escapeMarkdownV2 = (text: string): string => {
    return text.replace(/([_*\[\]()~`>#+\-=|{}.!])/g, '\\$1');
  };

  return (
    `*Booking Cancelled \\- Review Refund Eligibility*\n\n` +
    `*Guest\\:* ${escapeMarkdownV2(guestName)}\n` +
    `*Booking ID\\:* ${escapeMarkdownV2(bookingId)}\n` +
    `*Booking Details\\:*\n` +
    `  • Booked On\\: ${escapeMarkdownV2(bookedOn)}\n` +
    `  • Dates\\: ${escapeMarkdownV2(String(checkInDate))} \\-\\> ${escapeMarkdownV2(String(checkOutDate))}\n` +
    `  • Refund Amount\\: To be determined\n`
  );
}

/** Guest SMS when a manager takes over the conversation (Telegram barge-in). */
export function managerSteppingInSmsTemplate(): string {
  return 'Manager is stepping into this chat to assist you personally.';
}

/** Guest SMS when routing returns to Daisy AI after manager handback. */
export function managerSteppingOutSmsTemplate(): string {
  return 'Manager is stepping out of the chat. Daisy will handle your messages from now on.';
}

/** One code in a code text: a lockbox's, or a door code. */
export interface CodeSmsLine {
  /** The room it opens or holds the key for; null when the lookup has none. */
  room: string | null;
  /** The lockbox number, for a lockbox code. */
  lockbox?: string;
  code: string;
}

/** "<Hotel>: here is your door code." (or lockbox code, or several). */
function codeLinesHeading(hotelName: string, codes: CodeSmsLine[]): string {
  const kind = codes.some((line) => line.lockbox !== undefined)
    ? 'lockbox code'
    : 'door code';
  return `${hotelName}: here ${codes.length === 1 ? `is your ${kind}` : `are your ${kind}s`}.\n`;
}

/** One line per code: "Room 12: door code 4821", "Lockbox 3, code 1234". */
function codeLines(codes: CodeSmsLine[]): string[] {
  return codes.map((line) => {
    const code =
      line.lockbox !== undefined
        ? `lockbox ${line.lockbox}, code ${line.code}`
        : `door code ${line.code}`;
    return line.room
      ? `Room ${line.room}: ${code}`
      : code[0].toUpperCase() + code.slice(1);
  });
}

/**
 * The text a caller gets after being given their lockbox or door code(s) on
 * a call (`door_lock_config.code_sms`): one line per code, then the hotel's
 * instructions. Never a lockbox's NOTES, which staff write for each other.
 */
export function codeSMSTemplate(
  hotelName: string,
  codes: CodeSmsLine[],
  instructions: string,
  smsAgentEnabled = false,
): string {
  return (
    codeLinesHeading(hotelName, codes) +
    codeLines(codes)
      .map((line) => `${line}\n`)
      .join('') +
    (instructions ? `${instructions}\n` : '') +
    (smsAgentEnabled
      ? ''
      : 'Please note: this is an automated message — please do not reply.\n') +
    'Enjoy your stay!'
  );
}

/** What the guest check's code is for, as its text and email say it. */
function requestedThing(purpose: GuestVerificationPurpose): string {
  switch (purpose) {
    case GuestVerificationPurpose.INVOICE:
      return 'the invoice for your stay';
    case GuestVerificationPurpose.VERIFY:
      return 'a change to your reservation';
    default:
      return "your room's door code";
  }
}

/**
 * The one-time code a caller gives back to prove they are the guest
 * (`door_lock_config.guest_verification = sms_code`). The person texted may
 * not be the caller (a party member without a phone on the booking calls),
 * so it says what the code is for before the digits, and how to treat a text
 * nobody in the party asked for: the usual trick is someone contacting the
 * guest and asking them to read it out.
 */
export function guestVerificationSMSTemplate(
  hotelName: string,
  code: string,
  validMinutes: number,
  smsAgentEnabled = false,
  purpose = GuestVerificationPurpose.DOOR_CODE,
): string {
  return (
    `${hotelName}: someone contacting us asked for ${requestedThing(purpose)}. ` +
    `If that's you or someone in your party, give us this code in that conversation: ${code}. ` +
    `If not, ignore this text and don't share the code. Never give it to anyone who calls or texts you asking for it. ` +
    `It expires in ${validMinutes} minutes.` +
    (smsAgentEnabled
      ? ''
      : '\nPlease note: this is an automated message — please do not reply.')
  );
}

/** An email Daisy sends a guest: plain text, and the same text as simple HTML. */
export interface GuestEmailMessage {
  /** Never carries a code: the email service logs it. */
  subject: string;
  textBody: string;
  htmlBody: string;
}

const AUTOMATED_EMAIL_NOTE =
  'This is an automated message — please do not reply.';

/** Paragraphs (blank-line separated) of plain text as escaped HTML. */
function guestEmail(subject: string, paragraphs: string[]): GuestEmailMessage {
  const textBody = paragraphs.join('\n\n');
  const htmlBody = paragraphs
    .map(
      (paragraph) =>
        `<p style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#333333;">${escapeHtml(
          paragraph,
        ).replace(/\n/g, '<br/>')}</p>`,
    )
    .join('\n');
  return { subject, textBody, htmlBody };
}

/**
 * The email version of {@link guestVerificationSMSTemplate}, for a guest
 * whose phone can't get texts (`channel: email`). Same wording, with the
 * code on a line of its own.
 */
export function guestVerificationEmailTemplate(
  hotelName: string,
  code: string,
  validMinutes: number,
  purpose = GuestVerificationPurpose.DOOR_CODE,
): GuestEmailMessage {
  return guestEmail(`${hotelName}: your verification code`, [
    `${hotelName}: someone contacting us asked for ${requestedThing(purpose)}.`,
    `If that's you or someone in your party, give us this code in that conversation:\n${code}`,
    `It expires in ${validMinutes} minutes.`,
    `If not, ignore this email and don't share the code. Never give it to anyone who calls, texts or emails you asking for it.`,
    AUTOMATED_EMAIL_NOTE,
  ]);
}

/**
 * The door code(s) emailed to the guest email on the reservation after the
 * caller passed the door-code check: the lines of {@link codeSMSTemplate},
 * then the hotel's instructions.
 */
export function doorCodeEmailTemplate(
  hotelName: string,
  codes: CodeSmsLine[],
  instructions: string,
): GuestEmailMessage {
  return guestEmail(`${hotelName}: your door code`, [
    codeLinesHeading(hotelName, codes) + codeLines(codes).join('\n'),
    ...(instructions ? [instructions] : []),
    `If you didn't ask for this, ignore this email. Never share the code with anyone who calls, texts or emails you asking for it.`,
    AUTOMATED_EMAIL_NOTE,
    'Enjoy your stay!',
  ]);
}

/**
 * The hotel's parking registration link, texted to the mobile on the
 * reservation after the caller passed the door-code check
 * (`POST /daisy/guest-verification/send-door-code`, `send: parking_link`).
 */
export function parkingLinkSMSTemplate(
  hotelName: string,
  url: string,
  smsAgentEnabled = false,
): string {
  return (
    `${hotelName}: here is the link to register your vehicle for parking during your stay: ${url}\n` +
    (smsAgentEnabled
      ? ''
      : 'Please note: this is an automated message — please do not reply.\n') +
    'Enjoy your stay!'
  );
}

/** The email version of {@link parkingLinkSMSTemplate}, to the email on the reservation. */
export function parkingLinkEmailTemplate(
  hotelName: string,
  url: string,
): GuestEmailMessage {
  return guestEmail(`${hotelName}: your parking registration link`, [
    `${hotelName}: here is the link to register your vehicle for parking during your stay:\n${url}`,
    `If you didn't ask for this, you can ignore this email.`,
    AUTOMATED_EMAIL_NOTE,
    'Enjoy your stay!',
  ]);
}

/** At most this many characters in a business-inquiry text: two SMS segments. */
export const BUSINESS_INQUIRY_SMS_MAX_LENGTH = 300;

/** What a caller gave for a business inquiry (`POST /escalations/business-inquiry`). */
export interface BusinessInquiryDetails {
  callerName: string;
  company?: string;
  callbackNumber?: string;
  reason: string;
}

function oneLine(text: string | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * The text a hotel's staff numbers get for a business inquiry
 * (`call_forwarding_configuration.business_inquiry_sms`), on one line with the
 * parts the caller gave. A longer one is cut to
 * {@link BUSINESS_INQUIRY_SMS_MAX_LENGTH} and ends in "..." (not "…", which
 * would switch the whole text to UCS-2 and triple its segments).
 */
export function businessInquirySMSTemplate(
  hotelName: string,
  details: BusinessInquiryDetails,
): string {
  const parts = [
    details.callerName,
    details.company,
    details.callbackNumber,
    details.reason,
  ]
    .map(oneLine)
    .filter(Boolean);
  const text = `Business inquiry (${oneLine(hotelName)}): ${parts.join(', ')}`;
  return text.length <= BUSINESS_INQUIRY_SMS_MAX_LENGTH
    ? text
    : `${text.slice(0, BUSINESS_INQUIRY_SMS_MAX_LENGTH - 3).trimEnd()}...`;
}

/**
 * The message saved and posted to the hotel's chat for a business inquiry.
 * The escalation adds the caller's name and number below it.
 */
export function businessInquiryEscalationMessage(
  details: BusinessInquiryDetails,
): string {
  return [
    `BUSINESS INQUIRY: ${details.reason}`,
    details.company ? `Company: ${details.company}` : '',
    details.callbackNumber ? `Callback: ${details.callbackNumber}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
