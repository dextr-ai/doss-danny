/* global describe, expect, it */
import { BadRequestError } from '@/errors/BadRequestError';
import { validateWrittenConfirmationFields } from '@/utils/validateReservationRequest';

const FIELDS = {
  quoted_total: '192.60',
  customer_first_name: 'Anna',
  customer_last_name: 'Schmidt',
  customer_email: 'anna@example.com',
  check_in: '2027-03-12',
};

describe('validateWrittenConfirmationFields', () => {
  it('returns the quoted total as a number', () => {
    expect(validateWrittenConfirmationFields(FIELDS)).toEqual({
      quotedTotal: 192.6,
    });
  });

  it.each([
    ['quoted_total', 'Missing quoted_total'],
    [
      'customer_last_name',
      "Missing customer_last_name; ask the guest's full name",
    ],
    ['customer_email', "Missing customer_email, the guest's email address"],
  ])('refuses a request without %s', (field, message) => {
    const body: Record<string, unknown> = { ...FIELDS };
    delete body[field];

    expect(() => validateWrittenConfirmationFields(body)).toThrow(
      BadRequestError,
    );
    expect(() => validateWrittenConfirmationFields(body)).toThrow(message);
  });

  it('refuses a blank last name', () => {
    expect(() =>
      validateWrittenConfirmationFields({ ...FIELDS, customer_last_name: ' ' }),
    ).toThrow("Missing customer_last_name; ask the guest's full name");
  });
});
