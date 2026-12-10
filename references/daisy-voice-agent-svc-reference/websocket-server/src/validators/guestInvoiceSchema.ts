import Joi from 'joi';
import { SessionType } from '../dtos/enum/SessionType';
import { BadRequestError } from '../errors/BadRequestError';
import { SendInvoiceToGuestRequest } from '../models/request/roomReservation';
import {
  destinationField,
  verificationIdSchema,
} from './guestVerificationSchemas';

export interface SendInvoiceToGuestRequestParams {
  session_type: SessionType;
  verification_id: string;
  /** The first field that tried to say where the invoice goes, if any (the service refuses it). */
  destination_field?: string;
}

const sendInvoiceToGuestSchema = Joi.object({
  verification_id: verificationIdSchema,
  session_type: Joi.string().required().messages({
    'any.required': 'Missing session_type',
  }),
});

/**
 * `POST /daisy/guest-verification/send-invoice`: the `verification_id` the
 * call passed `/check` with. Nothing in it says where the invoice goes: it
 * only ever goes to the email on the reservation, and a field naming a
 * destination is passed on as `destination_field` for the service to refuse.
 * Other fields (a `customer_name` the agent adds) are ignored.
 */
export function validateSendInvoiceToGuestRequestParams(
  params: SendInvoiceToGuestRequest,
): SendInvoiceToGuestRequestParams {
  const { error, value } = sendInvoiceToGuestSchema.validate(params, {
    stripUnknown: true,
  });
  if (error) {
    throw new BadRequestError(
      `validateSendInvoiceToGuestRequestParams:: ${error.message}`,
    );
  }
  return {
    session_type: value.session_type,
    verification_id: value.verification_id,
    destination_field: destinationField(params),
  };
}
