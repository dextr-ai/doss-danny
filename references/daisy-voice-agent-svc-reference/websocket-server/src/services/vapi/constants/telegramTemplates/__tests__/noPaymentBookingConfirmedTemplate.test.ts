import { SessionType } from '../../../../../dtos/enum/SessionType';
import {
  BookingConfirmedMessage,
  BookingPaymentNote,
  noPaymentBookingConfirmedTemplate,
} from '../paymentStatusTemplate';

const baseMessage: BookingConfirmedMessage = {
  phoneNumber: '+13102423210',
  bookingId: '159479',
  guestFirstName: 'Scott',
  guestLastName: 'Arnold',
  totalAmount: 300.24,
  sessionType: SessionType.CALL,
  paymentNote: BookingPaymentNote.COLLECT_AT_HOTEL,
  currency: 'CAD',
};

describe('noPaymentBookingConfirmedTemplate', () => {
  it('omits the pet fee line when petFee is missing', () => {
    const message = noPaymentBookingConfirmedTemplate(baseMessage);

    expect(message).not.toContain('add pets');
  });

  it('adds the pet note before the payment note when petFee is positive', () => {
    const message = noPaymentBookingConfirmedTemplate({
      ...baseMessage,
      petFee: 45,
      numPets: 2,
    });

    expect(message).toContain(
      '<b>🐾 Please modify the reservation to add pets</b>\n\n' +
        '• Number of pets: 2\n' +
        '• Pets fees to collect at the property: CA$45.00',
    );
    expect(message.indexOf('add pets')).toBeLessThan(
      message.indexOf(BookingPaymentNote.COLLECT_AT_HOTEL),
    );
  });

  it('shows no charged line when nothing was charged at booking', () => {
    const message = noPaymentBookingConfirmedTemplate(baseMessage);

    expect(message).toContain('Total Amount: CA$300.24\n\n');
    expect(message).not.toContain('Charged Now');
  });

  it('shows what was charged, without a warning, when it matches what was due now', () => {
    const message = noPaymentBookingConfirmedTemplate({
      ...baseMessage,
      paymentNote: BookingPaymentNote.CLOUDBEDS_CHARGED_AT_BOOKING,
      amountCharged: 300.27,
      amountDueNow: 300.24,
    });

    expect(message).toContain(
      'Total Amount: CA$300.24\nCharged Now: CA$300.27\n\n',
    );
    expect(message).not.toContain('was charged');
  });

  it('warns when the charge differs from what the guest was shown as due now', () => {
    const message = noPaymentBookingConfirmedTemplate({
      ...baseMessage,
      currency: 'USD',
      totalAmount: 342.39,
      paymentNote: BookingPaymentNote.CLOUDBEDS_CHARGED_AT_BOOKING,
      amountCharged: 303,
      amountDueNow: 342.39,
    });

    expect(message).toContain('Charged Now: $303.00');
    expect(message).toContain(
      '<b>⚠️ The guest was shown $342.39 due now, but $303.00 was charged.</b>',
    );
    expect(message.indexOf('was charged')).toBeLessThan(
      message.indexOf(BookingPaymentNote.CLOUDBEDS_CHARGED_AT_BOOKING),
    );
  });

  it('omits the number of pets line when numPets is missing', () => {
    const message = noPaymentBookingConfirmedTemplate({
      ...baseMessage,
      petFee: 45,
    });

    expect(message).toContain('Please modify the reservation to add pets');
    expect(message).not.toContain('Number of pets');
    expect(message).toContain(
      '• Pets fees to collect at the property: CA$45.00',
    );
  });
});
