import Joi from 'joi';
import { GuestVerificationPurpose } from '../dtos/enum/GuestVerificationPurpose';

/**
 * Request fields that would say where a guest check's code, the door code
 * or an invoice is sent. Any field whose name contains "email" counts too.
 * The session's own `caller_phone_number` and `assistant_phone_number`
 * don't.
 */
const DESTINATION_FIELDS = new Set([
  'to',
  'recipient',
  'destination',
  'send_to',
  'address',
  'phone',
  'phone_number',
  'mobile',
  'mobile_number',
  'cell_phone',
  'guest_phone',
  'guest_mobile',
  'recipient_phone',
  'number',
]);

/**
 * The first field, sent with a value, that tries to name where a code (or
 * an invoice) goes: they only ever go to a contact on the reservation.
 */
export function destinationField(
  params: object | null | undefined,
): string | undefined {
  return Object.entries(params ?? {}).find(([key, value]) => {
    const name = key.toLowerCase();
    return (
      (name.includes('email') || DESTINATION_FIELDS.has(name)) &&
      value !== null &&
      value !== undefined &&
      String(value).trim() !== ''
    );
  })?.[0];
}

/** `door_code`, `invoice` or `verify`; missing, null or blank: `door_code`. */
export const guestVerificationPurposeSchema = Joi.string()
  .trim()
  .lowercase()
  .valid(...Object.values(GuestVerificationPurpose))
  .empty(Joi.valid('', null))
  .default(GuestVerificationPurpose.DOOR_CODE)
  .messages({
    'any.only': "purpose must be 'door_code', 'invoice' or 'verify'",
    'string.base': "purpose must be 'door_code', 'invoice' or 'verify'",
  });

/** The `verification_id` the call passed `/check` with: required. */
export const verificationIdSchema = Joi.string().trim().required().messages({
  'string.base': 'verification_id must be a string',
  'string.empty': 'verification_id cannot be empty',
  'any.required':
    'Missing verification_id: use the id the caller passed the check with',
});
