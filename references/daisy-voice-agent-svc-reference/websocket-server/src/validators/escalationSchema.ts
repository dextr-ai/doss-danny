import Joi from 'joi';

export const UNKNOWN_CALLER_NAME = 'Unknown caller';

const trimmedRequiredString = Joi.string().trim().required();
const createEscalationSchema = Joi.object({
  message: trimmedRequiredString.messages({
    'string.base': 'Message must be a string',
    'string.empty': 'Message cannot be empty',
    'any.required': 'Message is required',
  }),
  // Callers in a hurry (emergencies especially) often never give a name; the
  // message must still reach staff, so a missing name is not a reason to drop it.
  full_name: Joi.string()
    .trim()
    .empty(['', null])
    .default(UNKNOWN_CALLER_NAME)
    .messages({
      'string.base': 'full_name must be a string',
    }),
}).options({ stripUnknown: true });

const optionalTrimmedString = (field: string) =>
  Joi.string()
    .trim()
    .empty(['', null])
    .messages({ 'string.base': `${field} must be a string` });

// POST /escalations/business-inquiry: only the reason is required, so an
// inquiry is never dropped because the caller gave no company or number.
const createBusinessInquirySchema = Joi.object({
  full_name: createEscalationSchema.extract('full_name'),
  company: optionalTrimmedString('company'),
  callback_number: optionalTrimmedString('callback_number'),
  reason: trimmedRequiredString.messages({
    'string.base': 'reason must be a string',
    'string.empty': 'reason cannot be empty',
    'any.required': 'reason is required',
  }),
}).options({ stripUnknown: true });

export { createBusinessInquirySchema, createEscalationSchema };
