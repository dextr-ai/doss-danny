import { chargeDiffersFromDueNow } from '../../../../cloudbeds/utils/chargeAtBooking';
import { PaymentStatus } from '../../../../dtos/enum/PaymentStatus';
import { SessionType } from '../../../../dtos/enum/SessionType';
import { formatCurrencyAmount } from '../../../../utils/helper';
import { sanitizeTelegramHTML } from '../../../../utils/sanitizeTelegramHTML';
export interface PaymentStatusMessage {
  status: PaymentStatus;
  phoneNumber: string;
  bookingId: string | null;
  amount: number;
  guestFirstName: string;
  totalAmount: number;
  sessionType: SessionType;
  guestLastName?: string;
  startDate?: Date;
  endDate?: Date;
  currency?: string;
  isAutoCharge?: boolean;
  retryInfo?: { attempt: number; maxRetries: number };
  /** Short internal reason for a failed payment, e.g. the gateway decline reason. */
  failureReason?: string;
}

function formatDate(date: Date | undefined): string {
  if (!date) return '';
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return `${day}/${month}/${year}`;
}

function formatPhoneForTelegram(
  phoneNumber: string | undefined | null,
  sessionType: SessionType,
): string {
  const raw = String(phoneNumber || '').trim();
  if (!raw) return '';
  if (sessionType === SessionType.CHAT) {
    return raw.startsWith('+') ? raw.slice(1) : raw;
  }
  return raw.startsWith('+') ? raw : `+${raw}`;
}

export enum BookingPaymentNote {
  COLLECT_AT_HOTEL = 'No payment has been collected. All payments to be collected by the hotel.',
  AUTO_CHARGE_LATER = 'No payment collected at booking. Payment will be auto-charged per hotel policy.',
  CLOUDBEDS_CARD_CAPTURE = 'Cloudbeds will handle the auto-charge as per the hotel configuration.',
  CLOUDBEDS_CHARGED_AT_BOOKING = 'Paid in full at booking through Cloudbeds Payments.',
  CLOUDBEDS_DEPOSIT_CHARGED_AT_BOOKING = 'Deposit charged at booking through Cloudbeds Payments. The remaining balance is collected by the hotel.',
  CLOUDBEDS_CHARGE_NEEDS_CHECK = 'Card on file, but the charge at booking was not confirmed for every room. Check the payment in Cloudbeds before charging again.',
}

export interface BookingConfirmedMessage {
  phoneNumber: string;
  bookingId: string | null;
  guestFirstName: string;
  totalAmount: number;
  sessionType: SessionType;
  paymentNote: BookingPaymentNote;
  guestLastName?: string;
  startDate?: Date;
  endDate?: Date;
  currency?: string;
  /** Rooms of the same booking the PMS refused after the others were booked. */
  failedBookingIds?: string[];
  /** Set only when the hotel must add pets and collect this (tax-inclusive) fee. */
  petFee?: number;
  /** Pets the hotel must add, summed over every room; sent with petFee. */
  numPets?: number;
  /** What the card was charged at booking; set only after a confirmed charge. */
  amountCharged?: number;
  /** What the review page showed as due now; sent with amountCharged. */
  amountDueNow?: number;
}

function formatAmount(amount: number, currency?: string): string {
  return sanitizeTelegramHTML(
    currency ? formatCurrencyAmount(currency, amount) : amount.toFixed(2),
  );
}

function petFeeCollectAtHotelNote(
  petFee: number,
  numPets?: number,
  currency?: string,
): string {
  const amount = sanitizeTelegramHTML(
    currency ? formatCurrencyAmount(currency, petFee) : String(petFee),
  );
  // Telegram HTML has no list tags, so the bullets are plain text.
  let note = `<b>🐾 Please modify the reservation to add pets</b>\n\n`;
  if (numPets) {
    note += `• Number of pets: ${numPets}\n`;
  }
  note += `• Pets fees to collect at the property: ${amount}`;
  return note;
}

export function noPaymentBookingConfirmedTemplate(
  message: BookingConfirmedMessage,
): string {
  const totalAmountValue = Number(message.totalAmount) || 0;
  const currency = message.currency;
  const formattedPhone = formatPhoneForTelegram(
    message.phoneNumber,
    message.sessionType,
  );
  const caller = formattedPhone
    ? `<a href="tel:${formattedPhone}">${sanitizeTelegramHTML(formattedPhone)}</a>`
    : '';

  const bookingId = sanitizeTelegramHTML(message.bookingId || '');
  const guestName = sanitizeTelegramHTML(
    `${message.guestFirstName || ''} ${message.guestLastName || ''}`.trim(),
  );
  const stay = sanitizeTelegramHTML(
    `${formatDate(message.startDate)} -> ${formatDate(message.endDate)}`,
  );
  const totalAmount = sanitizeTelegramHTML(
    !isNaN(totalAmountValue) && currency
      ? formatCurrencyAmount(currency, totalAmountValue)
      : '',
  );

  let text = '';
  switch (message.sessionType) {
    case SessionType.CALL:
      text += `Source: Call\n📞Caller: ${caller}\n`;
      break;
    case SessionType.WEB:
      text += `Source: Web\nCustomer phone: ${caller}\n`;
      break;
    case SessionType.CHAT:
      text += `Source: Chat\nCustomer ID: ${caller}\n`;
      break;
    case SessionType.SMS:
      text += `Source: SMS\nCustomer phone: ${caller}\n`;
      break;
  }

  const failedBookingIds = message.failedBookingIds ?? [];
  text += failedBookingIds.length
    ? `<b>⚠️ Booking Partly Confirmed</b>\n\n`
    : `<b>✅ Booking Confirmed</b>\n\n`;
  text += `Booking ID: ${bookingId}  |  Guest: ${guestName}\n`;
  text += `Stay: ${stay}\n`;
  text += `Total Amount: ${totalAmount}\n`;
  if (message.amountCharged != null) {
    text += `Charged Now: ${formatAmount(message.amountCharged, currency)}\n`;
  }
  text += '\n';
  if (
    message.amountCharged != null &&
    message.amountDueNow != null &&
    chargeDiffersFromDueNow({
      amountCharged: message.amountCharged,
      amountDueNow: message.amountDueNow,
    })
  ) {
    text +=
      `<b>⚠️ The guest was shown ${formatAmount(message.amountDueNow, currency)} due now, ` +
      `but ${formatAmount(message.amountCharged, currency)} was charged.</b> ` +
      `The reservation's balance in Cloudbeds was lower than the quote. Please check its total, taxes, fees and any earlier payments in Cloudbeds.\n\n`;
  }
  if (failedBookingIds.length) {
    text += `<b>Not booked:</b> ${sanitizeTelegramHTML(failedBookingIds.join(', '))}. Please follow up with the guest.\n\n`;
  }
  if (message.petFee != null) {
    text += `${petFeeCollectAtHotelNote(message.petFee, message.numPets, currency)}\n\n`;
  }
  const note = message.paymentNote;
  text += `<i>⚠️ ${sanitizeTelegramHTML(note)}</i>`;

  return text.trim();
}

export function paymentStatusTemplate(message: PaymentStatusMessage): string {
  const status = message.status;

  const amountValue = Number(message.amount) || 0;
  const totalAmountValue = Number(message.totalAmount) || 0;
  const remainingValue = Number(totalAmountValue - amountValue);
  const currency = message.currency;
  const formattedPhone = formatPhoneForTelegram(
    message.phoneNumber,
    message.sessionType,
  );
  const caller = formattedPhone
    ? `<a href="tel:${formattedPhone}">${sanitizeTelegramHTML(formattedPhone)}</a>`
    : '';

  const amount = sanitizeTelegramHTML(
    !isNaN(amountValue) && currency
      ? formatCurrencyAmount(currency, amountValue)
      : '',
  );

  const bookingId = sanitizeTelegramHTML(message.bookingId || '');

  const guestName = sanitizeTelegramHTML(
    `${message.guestFirstName || ''} ${message.guestLastName || ''}`.trim(),
  );

  const stay = sanitizeTelegramHTML(
    `${formatDate(message.startDate)} -> ${formatDate(message.endDate)}`,
  );

  const totalAmount = sanitizeTelegramHTML(
    !isNaN(totalAmountValue) && currency
      ? formatCurrencyAmount(currency, totalAmountValue)
      : '',
  );

  const remainingBalance = sanitizeTelegramHTML(
    !isNaN(remainingValue) && currency
      ? formatCurrencyAmount(currency, remainingValue)
      : '',
  );

  let text = '';
  switch (message.sessionType) {
    case SessionType.CALL:
      text += `Source: Call\n📞Caller: ${caller}\n`;
      break;
    case SessionType.WEB:
      text += `Source: Web\nCustomer phone: ${caller}\n`;
      break;
    case SessionType.CHAT:
      text += `Source: Chat\nCustomer ID: ${caller}\n`;
      break;
    case SessionType.SMS:
      text += `Source: SMS\nCustomer phone: ${caller}\n`;
      break;
  }

  switch (status) {
    case PaymentStatus.COMPLETED:
      text += `<b>✅ Payment Received</b>\n\n`;
      text += `Amount Received: <b>${amount}</b>\n`;
      break;
    case PaymentStatus.FAILED:
      if (message.isAutoCharge && message.retryInfo) {
        text += `<b>❌ Auto-Charge Failed — Retries Exhausted (${message.retryInfo.attempt}/${message.retryInfo.maxRetries})</b>\n\n`;
      } else if (message.isAutoCharge) {
        text += `<b>❌ Auto-Charge Payment Failed</b>\n\n`;
      } else {
        text += `<b>❌ Payment Failed</b>\n\n`;
      }
      text += `Attempted Amount: <b>${amount}</b>\n`;
      if (message.failureReason) {
        text += `Reason: ${sanitizeTelegramHTML(message.failureReason)}\n`;
      }
      break;
  }

  text += `Booking ID: ${bookingId}  |  Guest: ${guestName}\n`;
  text += `Stay: ${stay}\n`;
  text += `Total Amount: ${totalAmount}`;

  if (status === PaymentStatus.COMPLETED) {
    text += `  |  Remaining Balance: ${remainingBalance}`;
  }

  return text.trim();
}
