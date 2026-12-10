import Joi from 'joi';

/**
 * Body of PATCH /user/password. No minimum length beyond non-empty: Core enforces strength
 * for new passwords and also calls this to roll back to an old (possibly short) password.
 * @example
 * updateUserPasswordSchema.validate({ username: 'front@hotel.com', newPassword: 's3cret' }) => { value }
 */
export const updateUserPasswordSchema = Joi.object({
  username: Joi.string().trim().min(1).required().messages({
    'string.base': 'username must be a string',
    'string.empty': 'username cannot be empty',
    'any.required': 'username is required',
  }),
  newPassword: Joi.string().min(1).max(256).required().messages({
    'string.base': 'newPassword must be a string',
    'string.empty': 'newPassword cannot be empty',
    'string.max': 'newPassword must be at most 256 characters',
    'any.required': 'newPassword is required',
  }),
});
