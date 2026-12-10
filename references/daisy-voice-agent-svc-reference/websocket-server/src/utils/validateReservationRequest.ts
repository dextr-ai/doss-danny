import { Query } from 'express-serve-static-core';
import Joi from 'joi';
import { DoorCodeSendContent } from '../dtos/enum/DoorCodeSendContent';
import { GuestCodeChannel } from '../dtos/enum/GuestCodeChannel';
import { GuestVerificationPurpose } from '../dtos/enum/GuestVerificationPurpose';
import { SessionType } from '../dtos/enum/SessionType';
import { BadRequestError } from '../errors/BadRequestError';
import {
  GetAvailabilityRequestParams,
  GetRateCalendarRequestParams,
  GetSingleRoomAvailabilityRequestParams,
  GetWebAvailabilityRequestParams,
} from '../models/request/availability';
import {
  AddGuestContactRequest,
  AddReservationNoteRequest,
  CheckGuestVerificationRequest,
  CheckSisterPropertyAvailabilityRequest,
  CreateMultiRoomReservationRequest,
  CreateRoomReservationRequest,
  CreateWebRoomReservationRequest,
  GetDoorCodeRequest,
  GetLockboxCodeByNameRequest,
  GetLockboxCodeRequest,
  GetLoyalGuestRequest,
  GetReservationDetailsRequest,
  GetReservationStatusInWordsRequest,
  ModifyRoomReservationRequest,
  SendDoorCodeToGuestRequest,
  SendEmergencyPhoneAlertRequest,
  SendGuestVerificationRequest,
  SendUrgentPhoneAlertRequest,
} from '../models/request/roomReservation';
import { PlatformPricing } from '../types/reservation';
import {
  destinationField,
  guestVerificationPurposeSchema,
  verificationIdSchema,
} from '../validators/guestVerificationSchemas';
import { roundTaxRate } from './helper';

export interface GetAvailabilityQuery extends Query {
  start_date: string;
  end_date: string;
  num_adults: string;
  num_children: string;
}

export interface GetMultiRoomAvailabilityQuery extends Query {
  start_date: string;
  end_date: string;
  num_pets?: string;
}

export interface GetWebMultiRoomAvailabilityQuery extends Query {
  start_date: string;
  end_date: string;
  business_id?: string;
}

/** `promo_code` on the availability and create routes; blank or null is not sent. */
/**
 * A guest's promo code. Only a string is kept (trimmed; blank and null are
 * dropped); any other type is dropped too rather than refused, as the field
 * was before it existed, so no PMS's requests start failing over it.
 */
const promoCodeSchema = Joi.alternatives()
  .try(Joi.string().trim().empty(['', null]), Joi.any().strip())
  .optional();

export function validateRoomReservationRequest(
  reservationParams: CreateRoomReservationRequest,
): CreateRoomReservationRequest {
  const schema = Joi.object({
    check_in: Joi.string()
      .pattern(/^\d{4}-\d{2}-\d{2}$/)
      .required()
      .messages({
        'any.required': 'validateRoomReservationRequest:: Missing check_in',
        'string.pattern.base':
          'validateRoomReservationRequest:: check_in must be in YYYY-MM-DD format',
      }),
    check_out: Joi.string()
      .pattern(/^\d{4}-\d{2}-\d{2}$/)
      .required()
      .messages({
        'any.required': 'validateRoomReservationRequest:: Missing check_out',
        'string.pattern.base':
          'validateRoomReservationRequest:: check_out must be in YYYY-MM-DD format',
      }),
    num_adults: Joi.number()
      .required()
      .min(0)
      .options({ convert: true })
      .messages({
        'any.required': 'validateRoomReservationRequest:: Missing num_adults',
        'number.base':
          'validateRoomReservationRequest:: num_adults must be a number',
        'number.min':
          'validateRoomReservationRequest:: num_adults must be a non-negative number',
      }),
    num_children: Joi.number()
      .optional()
      .default(0)
      .min(0)
      .empty('')
      .empty(null)
      .options({ convert: true })
      .messages({
        'number.base':
          'validateRoomReservationRequest:: num_children must be a number',
        'number.min':
          'validateRoomReservationRequest:: num_children must be a non-negative number',
      }),
    num_pets: Joi.number()
      .optional()
      .default(0)
      .min(0)
      .empty('')
      .empty(null)
      .options({ convert: true })
      .messages({
        'number.base':
          'validateRoomReservationRequest:: num_pets must be a number',
        'number.min':
          'validateRoomReservationRequest:: num_pets must be a non-negative number',
      }),
    room_id: Joi.alternatives()
      .try(Joi.number().options({ convert: true }), Joi.string())
      .optional()
      .messages({
        'alternatives.match':
          'validateRoomReservationRequest:: room_id must be a number or string',
      }),
    unit_group_id: Joi.number().optional().options({ convert: true }).messages({
      'number.base':
        'validateRoomReservationRequest:: unit_group_id must be a number',
    }),
    session_type: Joi.string().required().messages({
      'any.required': 'validateRoomReservationRequest:: Missing session_type',
    }),
    // Calls and email may book before the guest's details are known: the guest enters them on the review page.
    customer_first_name: Joi.string().when('session_type', {
      switch: [
        { is: SessionType.CALL, then: Joi.optional() },
        { is: SessionType.EMAIL, then: Joi.optional().empty('') },
      ],
      otherwise: Joi.required().messages({
        'any.required':
          'validateRoomReservationRequest:: Missing customer first name',
      }),
    }),
    customer_last_name: Joi.string().when('session_type', {
      switch: [
        { is: SessionType.CALL, then: Joi.optional() },
        { is: SessionType.EMAIL, then: Joi.optional().empty('') },
      ],
      otherwise: Joi.required().messages({
        'any.required':
          'validateRoomReservationRequest:: Missing customer last name',
      }),
    }),
    // An email guest has no phone number yet; the review page asks for it.
    customer_phone_number: Joi.string().when('session_type', {
      is: Joi.string().valid(SessionType.EMAIL),
      then: Joi.optional().empty(''),
      otherwise: Joi.required().messages({
        'any.required':
          'validateRoomReservationRequest:: Missing customer phone number',
      }),
    }),
    customer_email: Joi.string().email().optional(),
    customer_address_state_or_province: Joi.string().optional(),
    customer_address_postal_code: Joi.string().optional(),
    customer_special_request: Joi.string().optional().allow('', null),
    rate_code: Joi.string().optional(), // mandatory for Stayntouch
    promo_code: promoCodeSchema,
    requested_room_number: Joi.alternatives()
      .try(Joi.string().trim().max(40), Joi.number().integer().min(0))
      .optional()
      .allow('', null),
  });

  const { error, value } = schema.validate(reservationParams, {
    abortEarly: false,
    stripUnknown: true,
  });
  if (error) {
    throw new BadRequestError(error.message);
  }

  if (!value.room_id && !value.unit_group_id) {
    throw new BadRequestError(
      'validateRoomReservationRequest:: Missing room_id or unit_group_id',
    );
  }

  if (
    value.room_id &&
    value.unit_group_id &&
    value.room_id !== value.unit_group_id
  ) {
    console.warn(
      `validateRoomReservationRequest:: Both room_id (${value.room_id}) and unit_group_id (${value.unit_group_id}) provided with different values. Using room_id.`,
    );
  }

  value.room_id = value.room_id || value.unit_group_id;
  delete value.unit_group_id;

  return value;
}

export function validateMultiRoomReservationRequest(
  reservationParams: CreateMultiRoomReservationRequest,
): CreateMultiRoomReservationRequest {
  const schema = Joi.object({
    check_in: Joi.string()
      .pattern(/^\d{4}-\d{2}-\d{2}$/)
      .required()
      .messages({
        'any.required':
          'validateMultiRoomReservationRequest:: Missing check_in',
        'string.pattern.base':
          'validateMultiRoomReservationRequest:: check_in must be in YYYY-MM-DD format',
      }),
    check_out: Joi.string()
      .pattern(/^\d{4}-\d{2}-\d{2}$/)
      .required()
      .messages({
        'any.required':
          'validateMultiRoomReservationRequest:: Missing check_out',
        'string.pattern.base':
          'validateMultiRoomReservationRequest:: check_out must be in YYYY-MM-DD format',
      }),
    room_ids: Joi.array()
      .items(
        Joi.alternatives().try(
          Joi.number().options({ convert: true }),
          Joi.string(),
        ),
      )
      .min(1)
      .optional()
      .messages({
        'array.base':
          'validateMultiRoomReservationRequest:: room_ids must be an array',
        'array.min':
          'validateMultiRoomReservationRequest:: room_ids must have at least one item',
      }),
    unit_group_ids: Joi.array()
      .items(
        Joi.alternatives().try(
          Joi.number().options({ convert: true }),
          Joi.string(),
        ),
      )
      .min(1)
      .optional()
      .messages({
        'array.base':
          'validateMultiRoomReservationRequest:: unit_group_ids must be an array',
        'array.min':
          'validateMultiRoomReservationRequest:: unit_group_ids must have at least one item',
      }),
    session_type: Joi.string().required().messages({
      'any.required':
        'validateMultiRoomReservationRequest:: Missing session_type',
    }),
    customer_first_name: Joi.string().when('session_type', {
      switch: [
        { is: SessionType.CALL, then: Joi.optional() },
        { is: SessionType.EMAIL, then: Joi.optional().empty('') },
      ],
      otherwise: Joi.required().messages({
        'any.required':
          'validateMultiRoomReservationRequest:: Missing customer first name',
      }),
    }),
    customer_last_name: Joi.string().when('session_type', {
      switch: [
        { is: SessionType.CALL, then: Joi.optional() },
        { is: SessionType.EMAIL, then: Joi.optional().empty('') },
      ],
      otherwise: Joi.required().messages({
        'any.required':
          'validateMultiRoomReservationRequest:: Missing customer last name',
      }),
    }),
    customer_phone_number: Joi.string().when('session_type', {
      is: Joi.string().valid(SessionType.EMAIL),
      then: Joi.optional().empty(''),
      otherwise: Joi.required().messages({
        'any.required':
          'validateMultiRoomReservationRequest:: Missing customer phone number',
      }),
    }),
    people_per_room: Joi.object()
      .pattern(
        Joi.string(),
        Joi.array().items(
          Joi.object({
            num_adults: Joi.number().required().options({ convert: true }),
            num_children: Joi.number()
              .optional()
              .default(0)
              .min(0)
              .empty('')
              .empty(null)
              .options({ convert: true })
              .messages({
                'number.base':
                  'validateMultiRoomReservationRequest:: num_children must be a number',
                'number.min':
                  'validateMultiRoomReservationRequest:: num_children must be a non-negative number',
              }),
            num_pets: Joi.number()
              .optional()
              .default(0)
              .min(0)
              .empty('')
              .empty(null)
              .options({ convert: true })
              .messages({
                'number.base':
                  'validateMultiRoomReservationRequest:: num_pets must be a number',
                'number.min':
                  'validateMultiRoomReservationRequest:: num_pets must be a non-negative number',
              }),
          }),
        ),
      )
      .optional()
      .messages({
        'object.base':
          'validateMultiRoomReservationRequest:: Missing people_per_room',
      }),

    people_per_unit_group: Joi.object()
      .pattern(
        Joi.string(),
        Joi.array().items(
          Joi.object({
            num_adults: Joi.number().required().options({ convert: true }),
            num_children: Joi.number()
              .optional()
              .default(0)
              .min(0)
              .empty('')
              .empty(null)
              .options({ convert: true })
              .messages({
                'number.base':
                  'validateMultiRoomReservationRequest:: num_children must be a number',
                'number.min':
                  'validateMultiRoomReservationRequest:: num_children must be a non-negative number',
              }),
            num_pets: Joi.number()
              .optional()
              .default(0)
              .min(0)
              .empty('')
              .empty(null)
              .options({ convert: true })
              .messages({
                'number.base':
                  'validateMultiRoomReservationRequest:: num_pets must be a number',
                'number.min':
                  'validateMultiRoomReservationRequest:: num_pets must be a non-negative number',
              }),
          }),
        ),
      )
      .optional()
      .messages({
        'object.base':
          'validateMultiRoomReservationRequest:: Missing people_per_unit_group',
      }),
    customer_email: Joi.string().email().optional(),
    customer_address_state_or_province: Joi.string().optional(),
    customer_address_postal_code: Joi.string().optional(),
    customer_special_request: Joi.string().optional().allow('', null),
    rate_code: Joi.string().optional(),
    rate_codes_per_room: Joi.object()
      .pattern(Joi.string(), Joi.string())
      .optional(),
    promo_code: promoCodeSchema,
  });

  const { error, value } = schema.validate(reservationParams, {
    abortEarly: true,
    stripUnknown: true,
  });
  if (error) {
    throw new BadRequestError(error.message);
  }

  if (!value.room_ids && !value.unit_group_ids) {
    throw new BadRequestError(
      'validateMultiRoomReservationRequest:: Missing room_ids or unit_group_ids',
    );
  }

  if (value.room_ids && value.unit_group_ids) {
    console.warn(
      `validateMultiRoomReservationRequest:: Both room_ids and unit_group_ids provided. Using room_ids.`,
    );
  }

  value.room_ids = value.room_ids || value.unit_group_ids;
  delete value.unit_group_ids;

  if (!value.people_per_room && !value.people_per_unit_group) {
    throw new BadRequestError(
      'validateMultiRoomReservationRequest:: Missing people_per_room or people_per_unit_group',
    );
  }

  if (value.people_per_room && value.people_per_unit_group) {
    console.warn(
      `validateMultiRoomReservationRequest:: Both people_per_room and people_per_unit_group provided. Using people_per_room.`,
    );
  }

  value.people_per_room = value.people_per_room || value.people_per_unit_group;
  delete value.people_per_unit_group;

  return value;
}

const webRoomReservationSchema = Joi.object({
  business_id: Joi.string().required().messages({
    'any.required': 'validateWebRoomReservationRequest:: Missing business_id',
    'string.empty': 'validateWebRoomReservationRequest:: Missing business_id',
  }),
  check_in: Joi.string()
    .pattern(/^\d{4}-\d{2}-\d{2}$/)
    .required()
    .messages({
      'any.required': 'validateWebRoomReservationRequest:: Missing check_in',
      'string.empty': 'validateWebRoomReservationRequest:: Missing check_in',
      'string.pattern.base':
        'validateWebRoomReservationRequest:: check_in must be in YYYY-MM-DD format',
    }),
  check_out: Joi.string()
    .pattern(/^\d{4}-\d{2}-\d{2}$/)
    .required()
    .messages({
      'any.required': 'validateWebRoomReservationRequest:: Missing check_out',
      'string.empty': 'validateWebRoomReservationRequest:: Missing check_out',
      'string.pattern.base':
        'validateWebRoomReservationRequest:: check_out must be in YYYY-MM-DD format',
    }),
  room_ids: Joi.array()
    .items(Joi.number())
    .min(1)
    .optional()
    .options({ convert: true })
    .messages({
      'array.base':
        'validateWebRoomReservationRequest:: room_ids must be an array',
      'array.min':
        'validateWebRoomReservationRequest:: room_ids must have at least one item',
    }),
  unit_group_ids: Joi.array()
    .items(Joi.number())
    .min(1)
    .optional()
    .options({ convert: true })
    .messages({
      'array.base':
        'validateWebRoomReservationRequest:: unit_group_ids must be an array',
      'array.min':
        'validateWebRoomReservationRequest:: unit_group_ids must have at least one item',
    }),
  people_per_room: Joi.object()
    .pattern(
      Joi.string(),
      Joi.array().items(
        Joi.object({
          num_adults: Joi.number().required().options({ convert: true }),
          num_children: Joi.number()
            .optional()
            .default(0)
            .min(0)
            .empty('')
            .empty(null)
            .options({ convert: true })
            .messages({
              'number.base':
                'validateWebRoomReservationRequest:: num_children must be a number',
              'number.min':
                'validateWebRoomReservationRequest:: num_children must be a non-negative number',
            }),
          num_pets: Joi.number()
            .optional()
            .default(0)
            .min(0)
            .empty('')
            .empty(null)
            .options({ convert: true })
            .messages({
              'number.base':
                'validateWebRoomReservationRequest:: num_pets must be a number',
              'number.min':
                'validateWebRoomReservationRequest:: num_pets must be a non-negative number',
            }),
        }),
      ),
    )
    .optional()
    .messages({
      'object.base':
        'validateWebRoomReservationRequest:: Missing people_per_room',
    }),
  people_per_unit_group: Joi.object()
    .pattern(
      Joi.string(),
      Joi.array().items(
        Joi.object({
          num_adults: Joi.number().required().options({ convert: true }),
          num_children: Joi.number()
            .optional()
            .default(0)
            .min(0)
            .empty('')
            .empty(null)
            .options({ convert: true })
            .messages({
              'number.base':
                'validateWebRoomReservationRequest:: num_children must be a number',
              'number.min':
                'validateWebRoomReservationRequest:: num_children must be a non-negative number',
            }),
          num_pets: Joi.number()
            .optional()
            .default(0)
            .min(0)
            .empty('')
            .empty(null)
            .options({ convert: true })
            .messages({
              'number.base':
                'validateWebRoomReservationRequest:: num_pets must be a number',
              'number.min':
                'validateWebRoomReservationRequest:: num_pets must be a non-negative number',
            }),
        }),
      ),
    )
    .optional()
    .messages({
      'object.base':
        'validateWebRoomReservationRequest:: Missing people_per_unit_group',
    }),
  customer_first_name: Joi.string().required().messages({
    'any.required':
      'validateWebRoomReservationRequest:: Missing customer first name',
    'string.empty':
      'validateWebRoomReservationRequest:: Missing customer first name',
  }),
  customer_last_name: Joi.string().required().messages({
    'any.required':
      'validateWebRoomReservationRequest:: Missing customer last name',
    'string.empty':
      'validateWebRoomReservationRequest:: Missing customer last name',
  }),
  customer_phone_number: Joi.string().required().messages({
    'any.required':
      'validateWebRoomReservationRequest:: Missing customer phone number',
    'string.empty':
      'validateWebRoomReservationRequest:: Missing customer phone number',
  }),
  customer_email: Joi.string().email().required().messages({
    'any.required':
      'validateWebRoomReservationRequest:: Missing customer email',
    'string.empty':
      'validateWebRoomReservationRequest:: Missing customer email',
    'string.email':
      'validateWebRoomReservationRequest:: Invalid customer email format',
  }),
  customer_address_state_or_province: Joi.string().required().messages({
    'any.required':
      'validateWebRoomReservationRequest:: Missing customer address state or province',
    'string.empty':
      'validateWebRoomReservationRequest:: Missing customer address state or province',
  }),
  customer_address_postal_code: Joi.string().required().messages({
    'any.required':
      'validateWebRoomReservationRequest:: Missing customer address postal code',
    'string.empty':
      'validateWebRoomReservationRequest:: Missing customer address postal code',
  }),
  rate_codes_per_room: Joi.object()
    .pattern(Joi.string(), Joi.string())
    .optional(),
  rate_code: Joi.string().optional(),
});

export function validateWebRoomReservationRequest(
  reservationParams: CreateWebRoomReservationRequest,
): CreateWebRoomReservationRequest {
  const { error, value } = webRoomReservationSchema.validate(
    reservationParams,
    {
      abortEarly: false,
      stripUnknown: true,
    },
  );

  if (error) {
    const errorMessage = error.details
      .map((detail) => detail.message)
      .join('; ');
    throw new BadRequestError(errorMessage);
  }

  if (!value.room_ids && !value.unit_group_ids) {
    throw new BadRequestError(
      'validateWebRoomReservationRequest:: Missing room_ids or unit_group_ids',
    );
  }

  if (value.room_ids && value.unit_group_ids) {
    console.warn(
      `validateWebRoomReservationRequest:: Both room_ids and unit_group_ids provided. Using room_ids.`,
    );
  }

  value.room_ids = value.room_ids || value.unit_group_ids;
  delete value.unit_group_ids;

  if (!value.people_per_room && !value.people_per_unit_group) {
    throw new BadRequestError(
      'validateWebRoomReservationRequest:: Missing people_per_room or people_per_unit_group',
    );
  }

  if (value.people_per_room && value.people_per_unit_group) {
    console.warn(
      `validateWebRoomReservationRequest:: Both people_per_room and people_per_unit_group provided. Using people_per_room.`,
    );
  }

  value.people_per_room = value.people_per_room || value.people_per_unit_group;
  delete value.people_per_unit_group;

  return value;
}

export function validateGetReservationDetailsRequestParams(
  params: GetReservationDetailsRequest,
  phoneNumber: string,
  assistantPhoneNumber: string,
): GetReservationDetailsRequest {
  let bookingId = params.booking_id;
  if (bookingId?.trim().toUpperCase().startsWith('BK')) {
    bookingId = bookingId.trim().toUpperCase();
    params.booking_id = bookingId;
  }
  if (!(bookingId || params.last_digits_phone_number || phoneNumber)) {
    throw new BadRequestError(
      'validateGetReservationDetailsRequestParams:: Missing booking_id or last_digits_phone_number or phone_number',
    );
  }
  if (!assistantPhoneNumber) {
    throw new BadRequestError(
      'validateGetReservationDetailsRequestParams:: Assistant phone number is required',
    );
  }
  if (!params.session_type) {
    throw new BadRequestError(
      'validateGetReservationDetailsRequestParams:: Missing session_type',
    );
  }
  if (params.last_digits_phone_number) {
    params.last_digits_phone_number = params.last_digits_phone_number.trim();
  }
  if (params.guest_name) {
    params.guest_name = params.guest_name.trim();
  }
  if (params.check_out_date) {
    const checkOutDate = params.check_out_date.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(checkOutDate)) {
      throw new BadRequestError(
        'validateGetReservationDetailsRequestParams:: check_out_date must be in YYYY-MM-DD format',
      );
    }
    if (!params.guest_name) {
      throw new BadRequestError(
        'Filtering by checkout date is possible only when the guest name is also provided',
      );
    }
    params.check_out_date = checkOutDate;
  }
  if (params.reservation_id_last_four) {
    const lastFour = params.reservation_id_last_four.trim();
    if (!params.guest_name) {
      throw new BadRequestError(
        'Filtering by reservation id is possible only when the guest name is also provided',
      );
    }
    if (lastFour.length !== 4) {
      throw new BadRequestError(
        'validateGetReservationDetailsRequestParams:: reservation_id_last_four must contain exactly 4 characters',
      );
    }
    params.reservation_id_last_four = lastFour;
  }

  return params;
}

/**
 * A door code is looked up either by booking_id, or by guest_name together with
 * check_out_date — never by name alone. booking_id is the id the guest quotes
 * back — a PMS confirmation number (`external_id`/`external_public_id`) for a
 * PMS-backed hotel, or Daisy's own `BK...` id otherwise; both resolve through
 * `findReservationWithDetails`, scoped to the caller's hotel. A name is a weak
 * key for something that opens a physical door and routinely matches several
 * reservations, so the check-out date is required alongside it; the error thrown
 * here is what tells the agent to ask the guest for that date.
 *
 * booking_id wins when supplied — guest_name/check_out_date are then unused.
 *
 * `callerIdLookup`: the hotel answers a request without booking_id by the
 * caller ID (Cloudbeds hotels with `door_lock_config.source_of_truth = daisy`),
 * so neither key is required and guest_name/check_out_date are never read. A
 * blank booking_id then counts as not sent.
 */
export function validateGetDoorCodeRequestParams(
  params: GetDoorCodeRequest,
  assistantPhoneNumber: string,
  { callerIdLookup = false }: { callerIdLookup?: boolean } = {},
): GetDoorCodeRequest {
  const bookingId = optionalText(params.booking_id)?.trim();
  const guestName = params.guest_name?.trim();
  const checkOutDate = params.check_out_date?.trim();

  if (bookingId) {
    params.booking_id = bookingId.toUpperCase().startsWith('BK')
      ? bookingId.toUpperCase()
      : bookingId;
  } else if (callerIdLookup) {
    params.booking_id = undefined;
  } else if (!guestName) {
    throw new BadRequestError(
      'validateGetDoorCodeRequestParams:: Missing booking_id or guest_name',
    );
  } else if (!checkOutDate) {
    throw new BadRequestError(
      'validateGetDoorCodeRequestParams:: check_out_date is required when looking up by guest_name — ask the guest for their check-out date',
    );
  }

  if (
    !callerIdLookup &&
    checkOutDate &&
    !/^\d{4}-\d{2}-\d{2}$/.test(checkOutDate)
  ) {
    throw new BadRequestError(
      'validateGetDoorCodeRequestParams:: check_out_date must be in YYYY-MM-DD format',
    );
  }

  params.guest_name = guestName;
  params.check_out_date = checkOutDate;

  if (!assistantPhoneNumber) {
    throw new BadRequestError(
      'validateGetDoorCodeRequestParams:: Assistant phone number is required',
    );
  }
  if (!params.session_type) {
    throw new BadRequestError(
      'validateGetDoorCodeRequestParams:: Missing session_type',
    );
  }

  return params;
}

/** A text or number field; blank, null and missing all count as not sent. */
function optionalText(value: unknown): string | undefined {
  return value === null || value === undefined || value === ''
    ? undefined
    : String(value);
}

export type GetLockboxCodeRequestParams = {
  session_type: SessionType;
  room_number?: string;
} & (
  | { booking_id: string; customer_name: string }
  | { booking_id?: undefined; booking_phone?: string; last_name?: string }
);

/** `room_number` on both lockbox routes: text or a number; blank or null is not sent. */
const lockboxRoomNumberSchema = Joi.alternatives()
  .try(Joi.string().trim().max(20).allow(''), Joi.number().integer().min(0))
  .allow(null)
  .messages({
    'alternatives.types': 'room_number must be a string or a number',
  });

/**
 * With a `booking_id`, `customer_name` is required as before; without one
 * (missing, blank or null), the request is for a phone lookup, with an
 * optional `booking_phone` and `last_name`.
 */
export function validateGetLockboxCodeRequestParams(
  params: GetLockboxCodeRequest,
): GetLockboxCodeRequestParams {
  const schema = Joi.object({
    booking_id: Joi.alternatives()
      .try(Joi.string().trim().max(64).allow(''), Joi.number().integer().min(0))
      .allow(null)
      .messages({
        'alternatives.types': 'booking_id must be a string or a number',
      }),
    room_number: lockboxRoomNumberSchema,
    customer_name: Joi.string().trim().max(200).allow('', null).messages({
      'string.base': 'customer_name must be a string',
    }),
    booking_phone: Joi.alternatives()
      .try(Joi.string().trim().max(40).allow(''), Joi.number().integer().min(0))
      .allow(null)
      .messages({
        'alternatives.types': 'booking_phone must be a string or a number',
      }),
    last_name: Joi.string().trim().max(100).allow('', null).messages({
      'string.base': 'last_name must be a string',
    }),
    session_type: Joi.string().required().messages({
      'any.required': 'Missing session_type',
    }),
  });

  const { error, value } = schema.validate(params, { stripUnknown: true });
  if (error) {
    throw new BadRequestError(
      `validateGetLockboxCodeRequestParams:: ${error.message}`,
    );
  }

  const roomNumber = optionalText(value.room_number);
  const bookingId = optionalText(value.booking_id);
  if (bookingId === undefined) {
    return {
      session_type: value.session_type,
      room_number: roomNumber,
      booking_phone: optionalText(value.booking_phone),
      last_name: optionalText(value.last_name),
    };
  }

  if (value.customer_name === undefined || value.customer_name === null) {
    throw new BadRequestError(
      'validateGetLockboxCodeRequestParams:: Missing customer_name',
    );
  }
  if (value.customer_name === '') {
    throw new BadRequestError(
      'validateGetLockboxCodeRequestParams:: customer_name cannot be empty',
    );
  }
  return {
    session_type: value.session_type,
    booking_id: bookingId.toUpperCase().startsWith('BK')
      ? bookingId.toUpperCase()
      : bookingId,
    customer_name: value.customer_name,
    room_number: roomNumber,
  };
}

export interface GetLockboxCodeByNameRequestParams {
  session_type: SessionType;
  /** The names to look the booking up by, each with a letter; never empty. */
  names: string[];
  /** Older tools only: the caller's own full name, which alone decides whose rooms. */
  caller_name?: string;
  check_out_date?: string;
  room_number?: string;
}

/** A name field of the by-name route: optional text, blank or null not sent. */
const lockboxNameFieldSchema = (field: string) =>
  Joi.string()
    .trim()
    .max(100)
    .allow('', null)
    .messages({
      'string.base': `${field} must be a string`,
      'string.max': `${field} must be at most 100 characters`,
    });

/**
 * `POST /daisy/lockbox-code/by-name`: the name the booking is under
 * (`name`), as the caller said it; older tools send `last_name` (the
 * booking's) and `caller_first_name` / `caller_last_name` (the caller's own)
 * instead, and every name sent is used. At least one name with a letter is
 * required. `check_out_date` is optional and narrows the search. A
 * `booking_id` or a guest name from a lookup is never read.
 */
export function validateGetLockboxCodeByNameRequestParams(
  params: GetLockboxCodeByNameRequest,
): GetLockboxCodeByNameRequestParams {
  const schema = Joi.object({
    name: lockboxNameFieldSchema('name'),
    last_name: lockboxNameFieldSchema('last_name'),
    caller_first_name: lockboxNameFieldSchema('caller_first_name'),
    caller_last_name: lockboxNameFieldSchema('caller_last_name'),
    check_out_date: Joi.string()
      .trim()
      .pattern(/^\d{4}-\d{2}-\d{2}$/)
      .allow('', null)
      .messages({
        'string.base': 'check_out_date must be a string',
        'string.pattern.base': 'check_out_date must be in YYYY-MM-DD format',
      }),
    room_number: lockboxRoomNumberSchema,
    session_type: Joi.string().required().messages({
      'any.required': 'Missing session_type',
    }),
  });

  const { error, value } = schema.validate(params, { stripUnknown: true });
  if (error) {
    throw new BadRequestError(
      `validateGetLockboxCodeByNameRequestParams:: ${error.message}`,
    );
  }
  const lastName = optionalText(value.last_name);
  const callerFirstName = optionalText(value.caller_first_name);
  const callerName = callerFirstName
    ? `${callerFirstName} ${optionalText(value.caller_last_name) ?? lastName ?? ''}`.trim()
    : undefined;
  const names = [
    ...new Set(
      [optionalText(value.name), lastName, callerName].filter(
        (name): name is string => name !== undefined && /\p{L}/u.test(name),
      ),
    ),
  ];
  if (names.length === 0) {
    throw new BadRequestError(
      'validateGetLockboxCodeByNameRequestParams:: Missing name: ask for the name the booking is under',
    );
  }
  return {
    session_type: value.session_type,
    names,
    ...(callerName !== undefined && /\p{L}/u.test(callerName)
      ? { caller_name: callerName }
      : {}),
    ...(optionalText(value.check_out_date) !== undefined
      ? { check_out_date: optionalText(value.check_out_date) }
      : {}),
    ...(optionalText(value.room_number) !== undefined
      ? { room_number: optionalText(value.room_number) }
      : {}),
  };
}

export interface SendGuestVerificationRequestParams {
  session_type: SessionType;
  booking_id: string;
  customer_name: string;
  channel: GuestCodeChannel;
  purpose: GuestVerificationPurpose;
  /** The first field that tried to say where the code goes, if any (the service refuses it). */
  destination_field?: string;
}

/** `sms` or `email`; missing, null or blank: `sms`. */
const guestCodeChannelSchema = Joi.string()
  .trim()
  .lowercase()
  .valid(...Object.values(GuestCodeChannel))
  .empty(Joi.valid('', null))
  .default(GuestCodeChannel.SMS)
  .messages({
    'any.only': "channel must be 'sms' or 'email'",
    'string.base': "channel must be 'sms' or 'email'",
  });

/** The reservation the agent found: required, text or a number. */
const requiredBookingIdSchema = Joi.alternatives()
  .try(Joi.string().trim().max(64), Joi.number().integer().min(0))
  .required()
  .messages({
    'alternatives.types': 'booking_id must be a string or a number',
    'any.required': "Missing booking_id: find the guest's reservation first",
  });

/** The caller's own first and last name: required. */
const callerFullNameSchema = Joi.string()
  .trim()
  .max(200)
  .pattern(/\S\s+\S/)
  .required()
  .messages({
    'string.base': 'customer_name must be a string',
    'string.empty': "customer_name must be the caller's first and last name",
    'string.pattern.base':
      "customer_name must be the caller's first and last name",
    'any.required':
      "Missing customer_name: ask for the caller's first and last name",
  });

/**
 * A {@link requiredBookingIdSchema} value as text, Daisy's `BK…` ids
 * upper-cased; a blank one is a 400 from `validator`.
 */
function requiredBookingId(value: string | number, validator: string): string {
  const bookingId = String(value).trim();
  if (!bookingId) {
    throw new BadRequestError(
      `${validator}:: Missing booking_id: find the guest's reservation first`,
    );
  }
  return bookingId.toUpperCase().startsWith('BK')
    ? bookingId.toUpperCase()
    : bookingId;
}

/**
 * `POST /daisy/guest-verification/send`: the reservation the agent found and
 * the caller's first and last name, both required.
 */
export function validateSendGuestVerificationRequestParams(
  params: SendGuestVerificationRequest,
): SendGuestVerificationRequestParams {
  const schema = Joi.object({
    booking_id: requiredBookingIdSchema,
    customer_name: callerFullNameSchema,
    channel: guestCodeChannelSchema,
    purpose: guestVerificationPurposeSchema,
    session_type: Joi.string().required().messages({
      'any.required': 'Missing session_type',
    }),
  });

  const { error, value } = schema.validate(params, { stripUnknown: true });
  if (error) {
    throw new BadRequestError(
      `validateSendGuestVerificationRequestParams:: ${error.message}`,
    );
  }
  return {
    session_type: value.session_type,
    booking_id: requiredBookingId(
      value.booking_id,
      'validateSendGuestVerificationRequestParams',
    ),
    customer_name: value.customer_name,
    channel: value.channel,
    purpose: value.purpose,
    destination_field: destinationField(params),
  };
}

/**
 * The hotel's agent name the notes are signed with: a fixed parameter of the
 * hotel's tool, never what a caller says. Blank or missing: the default.
 */
const agentNameSchema = Joi.string()
  .trim()
  .max(40)
  .pattern(/^\p{L}[\p{L} .'-]*$/u)
  .allow('', null)
  .messages({
    'string.base': 'agent_name must be a string',
    'string.max': 'agent_name must be at most 40 characters',
    'string.pattern.base': 'agent_name must be a name (letters only)',
  });

export interface AddReservationNoteRequestParams {
  session_type: SessionType;
  booking_id: string;
  customer_name: string;
  note: string;
  agent_name?: string;
}

/** A longer note is a 400; up to this, the service cuts it to fit. */
const RESERVATION_NOTE_REQUEST_MAX = 2000;

/**
 * `POST /daisy/reservation/note`: the reservation the agent found, the
 * caller's first and last name and the note, all required.
 */
export function validateAddReservationNoteRequestParams(
  params: AddReservationNoteRequest,
): AddReservationNoteRequestParams {
  const schema = Joi.object({
    booking_id: requiredBookingIdSchema,
    customer_name: callerFullNameSchema,
    note: Joi.string()
      .trim()
      .max(RESERVATION_NOTE_REQUEST_MAX)
      .required()
      .messages({
        'string.base': 'note must be a string',
        'string.empty': 'note cannot be empty',
        'string.max': `note must be at most ${RESERVATION_NOTE_REQUEST_MAX} characters`,
        'any.required': 'Missing note: say what the front desk should know',
      }),
    agent_name: agentNameSchema,
    session_type: Joi.string().required().messages({
      'any.required': 'Missing session_type',
    }),
  });

  const { error, value } = schema.validate(params, { stripUnknown: true });
  if (error) {
    throw new BadRequestError(
      `validateAddReservationNoteRequestParams:: ${error.message}`,
    );
  }
  return {
    session_type: value.session_type,
    booking_id: requiredBookingId(
      value.booking_id,
      'validateAddReservationNoteRequestParams',
    ),
    customer_name: value.customer_name,
    note: value.note,
    ...(optionalText(value.agent_name) !== undefined
      ? { agent_name: optionalText(value.agent_name) }
      : {}),
  };
}

export interface AddGuestContactRequestParams {
  session_type: SessionType;
  booking_id: string;
  customer_name: string;
  phone?: string;
  use_caller_number: boolean;
  email?: string;
  agent_name?: string;
}

/**
 * `POST /daisy/reservation/guest-contact`: the reservation the agent found,
 * the caller's first and last name, and at least one of `phone` (or
 * `use_caller_number: true`, not both) and `email`. Whether the phone number
 * and email are usable is the service's answer, not a 400.
 */
export function validateAddGuestContactRequestParams(
  params: AddGuestContactRequest,
): AddGuestContactRequestParams {
  const schema = Joi.object({
    booking_id: requiredBookingIdSchema,
    customer_name: callerFullNameSchema,
    phone: Joi.alternatives()
      .try(Joi.string().trim().max(40).allow(''), Joi.number().integer().min(0))
      .allow(null)
      .messages({
        'alternatives.types': 'phone must be a string or a number',
      }),
    use_caller_number: Joi.boolean().allow(null).messages({
      'boolean.base': 'use_caller_number must be true or false',
    }),
    email: Joi.string().trim().max(254).allow('', null).messages({
      'string.base': 'email must be a string',
      'string.max': 'email must be at most 254 characters',
    }),
    agent_name: agentNameSchema,
    session_type: Joi.string().required().messages({
      'any.required': 'Missing session_type',
    }),
  });

  const { error, value } = schema.validate(params, { stripUnknown: true });
  if (error) {
    throw new BadRequestError(
      `validateAddGuestContactRequestParams:: ${error.message}`,
    );
  }
  const phone = optionalText(value.phone);
  const email = optionalText(value.email);
  const useCallerNumber = value.use_caller_number === true;
  if (useCallerNumber && phone !== undefined) {
    throw new BadRequestError(
      'validateAddGuestContactRequestParams:: Send either phone or use_caller_number, not both',
    );
  }
  if (!useCallerNumber && phone === undefined && email === undefined) {
    throw new BadRequestError(
      'validateAddGuestContactRequestParams:: Missing phone or email: ask which contact the guest wants to leave',
    );
  }
  return {
    session_type: value.session_type,
    booking_id: requiredBookingId(
      value.booking_id,
      'validateAddGuestContactRequestParams',
    ),
    customer_name: value.customer_name,
    ...(phone !== undefined ? { phone } : {}),
    use_caller_number: useCallerNumber,
    ...(email !== undefined ? { email } : {}),
    ...(optionalText(value.agent_name) !== undefined
      ? { agent_name: optionalText(value.agent_name) }
      : {}),
  };
}

export interface SendDoorCodeToGuestRequestParams {
  session_type: SessionType;
  verification_id: string;
  channel: GuestCodeChannel;
  send: DoorCodeSendContent;
  customer_name?: string;
  /** The first field that tried to say where the code goes, if any (the service refuses it). */
  destination_field?: string;
}

/** `door_code` or `parking_link`; missing, null or blank: `door_code`. */
const doorCodeSendContentSchema = Joi.string()
  .trim()
  .lowercase()
  .valid(...Object.values(DoorCodeSendContent))
  .empty(Joi.valid('', null))
  .default(DoorCodeSendContent.DOOR_CODE)
  .messages({
    'any.only': "send must be 'door_code' or 'parking_link'",
    'string.base': "send must be 'door_code' or 'parking_link'",
  });

/**
 * `POST /daisy/guest-verification/send-door-code`: the `verification_id` the
 * call passed `/check` with, and how to send the door code.
 */
export function validateSendDoorCodeToGuestRequestParams(
  params: SendDoorCodeToGuestRequest,
): SendDoorCodeToGuestRequestParams {
  const schema = Joi.object({
    verification_id: verificationIdSchema,
    channel: guestCodeChannelSchema,
    send: doorCodeSendContentSchema,
    customer_name: Joi.string()
      .trim()
      .max(200)
      .optional()
      .empty(Joi.valid('', null))
      .messages({ 'string.base': 'customer_name must be a string' }),
    session_type: Joi.string().required().messages({
      'any.required': 'Missing session_type',
    }),
  });

  const { error, value } = schema.validate(params, { stripUnknown: true });
  if (error) {
    throw new BadRequestError(
      `validateSendDoorCodeToGuestRequestParams:: ${error.message}`,
    );
  }
  return {
    session_type: value.session_type,
    verification_id: value.verification_id,
    channel: value.channel,
    send: value.send,
    customer_name: value.customer_name,
    destination_field: destinationField(params),
  };
}

export interface CheckGuestVerificationRequestParams {
  session_type: SessionType;
  verification_id: string;
  code: string;
}

/** `POST /daisy/guest-verification/check`: the id `/send` returned and the code read back. */
export function validateCheckGuestVerificationRequestParams(
  params: CheckGuestVerificationRequest,
): CheckGuestVerificationRequestParams {
  const schema = Joi.object({
    verification_id: Joi.string().trim().required().messages({
      'string.base': 'verification_id must be a string',
      'string.empty': 'verification_id cannot be empty',
      'any.required':
        'Missing verification_id: use the id the send step returned',
    }),
    code: Joi.alternatives()
      .try(Joi.string().trim().max(40), Joi.number().integer().min(0))
      .required()
      .messages({
        'alternatives.types': 'code must be a string or a number',
        'any.required': 'Missing code: ask the caller to read the code back',
      }),
    session_type: Joi.string().required().messages({
      'any.required': 'Missing session_type',
    }),
  });

  const { error, value } = schema.validate(params, { stripUnknown: true });
  if (error) {
    throw new BadRequestError(
      `validateCheckGuestVerificationRequestParams:: ${error.message}`,
    );
  }
  return {
    session_type: value.session_type,
    verification_id: value.verification_id,
    // Codes never start with 0, so a number keeps all its digits.
    code: String(value.code),
  };
}

export interface SendEmergencyPhoneAlertRequestParams {
  session_type: SessionType;
  summary?: string;
}

/**
 * `POST /daisy/escalation/emergency-phone-alert`: only `session_type` is
 * required. A missing, blank or null `summary` still phones the manager, who
 * then hears that a guest reported an emergency; a long one is cut, never
 * refused.
 */
export function validateSendEmergencyPhoneAlertRequestParams(
  params: SendEmergencyPhoneAlertRequest,
): SendEmergencyPhoneAlertRequestParams {
  const schema = Joi.object({
    summary: Joi.string().trim().optional().allow('', null).messages({
      'string.base': 'summary must be a string',
    }),
    session_type: Joi.string().required().messages({
      'any.required': 'Missing session_type',
    }),
  });

  const { error, value } = schema.validate(params, { stripUnknown: true });
  if (error) {
    throw new BadRequestError(
      `validateSendEmergencyPhoneAlertRequestParams:: ${error.message}`,
    );
  }
  return {
    session_type: value.session_type,
    ...(value.summary ? { summary: value.summary } : {}),
  };
}

export interface SendUrgentPhoneAlertRequestParams {
  session_type: SessionType;
  summary: string;
  guest_name?: string;
  room?: string;
  transfer_attempted: boolean;
}

/**
 * `POST /daisy/escalation/urgent-phone-alert`: `summary` and `session_type`
 * are required. `transfer_attempted` is a boolean, or "true"/"false" as an
 * agent may send it; missing means false.
 */
export function validateSendUrgentPhoneAlertRequestParams(
  params: SendUrgentPhoneAlertRequest,
): SendUrgentPhoneAlertRequestParams {
  const schema = Joi.object({
    summary: Joi.string().trim().required().messages({
      'string.base': 'summary must be a string',
      'string.empty': 'summary cannot be empty',
      'any.required': 'Missing summary',
    }),
    guest_name: Joi.string()
      .trim()
      .max(100)
      .optional()
      .allow('', null)
      .messages({
        'string.base': 'guest_name must be a string',
        'string.max': 'guest_name must be at most 100 characters',
      }),
    room: Joi.string().trim().max(40).optional().allow('', null).messages({
      'string.base': 'room must be a string',
      'string.max': 'room must be at most 40 characters',
    }),
    transfer_attempted: Joi.boolean().optional().allow(null).messages({
      'boolean.base': 'transfer_attempted must be true or false',
    }),
    session_type: Joi.string().required().messages({
      'any.required': 'Missing session_type',
    }),
  });

  const { error, value } = schema.validate(params, { stripUnknown: true });
  if (error) {
    throw new BadRequestError(
      `validateSendUrgentPhoneAlertRequestParams:: ${error.message}`,
    );
  }
  return {
    session_type: value.session_type,
    summary: value.summary,
    ...(value.guest_name ? { guest_name: value.guest_name } : {}),
    ...(value.room ? { room: value.room } : {}),
    transfer_attempted: value.transfer_attempted === true,
  };
}

export interface GetLoyalGuestRequestParams {
  session_type: SessionType;
  include_last_stay: boolean;
}

/**
 * `POST /daisy/guest/loyalty`: only `session_type` is required.
 * `include_last_stay` is a boolean, or "true"/"false" as an agent may send it.
 */
export function validateGetLoyalGuestRequestParams(
  params: GetLoyalGuestRequest,
): GetLoyalGuestRequestParams {
  const schema = Joi.object({
    include_last_stay: Joi.boolean().optional().allow(null).messages({
      'boolean.base': 'include_last_stay must be true or false',
    }),
    session_type: Joi.string()
      .valid(...Object.values(SessionType))
      .required()
      .messages({
        'any.required': 'Missing session_type',
        'any.only': `session_type must be one of ${Object.values(SessionType).join(', ')}`,
      }),
  });

  const { error, value } = schema.validate(params, { stripUnknown: true });
  if (error) {
    throw new BadRequestError(
      `validateGetLoyalGuestRequestParams:: ${error.message}`,
    );
  }
  return {
    session_type: value.session_type,
    include_last_stay: value.include_last_stay === true,
  };
}

export function validateGetSingleRoomAvailabilityRequestParams(
  params: GetAvailabilityQuery,
): GetSingleRoomAvailabilityRequestParams {
  const schema = Joi.object({
    start_date: Joi.string()
      .pattern(/^\d{4}-\d{2}-\d{2}$/)
      .required()
      .messages({
        'string.pattern.base': 'start_date must be in YYYY-MM-DD format',
        'any.required': 'Missing required parameter: start_date',
      }),
    end_date: Joi.string()
      .pattern(/^\d{4}-\d{2}-\d{2}$/)
      .required()
      .messages({
        'string.pattern.base': 'end_date must be in YYYY-MM-DD format',
        'any.required': 'Missing required parameter: end_date',
      }),
    num_adults: Joi.number().required().options({ convert: true }).messages({
      'any.required': 'Missing num_adults',
      'number.base': 'num_adults must be a number',
    }),
    num_children: Joi.number()
      .optional()
      .default(0)
      .empty(['', null])
      .options({ convert: true }),
    num_pets: Joi.number()
      .optional()
      .default(0)
      .empty(['', null])
      .options({ convert: true }),
    session_type: Joi.string().required().messages({
      'any.required': 'Missing session_type',
    }),
    booking_link: Joi.boolean().optional().default(false),
    promo_code: promoCodeSchema,
  });

  const { error, value } = schema.validate(params, { stripUnknown: true });
  if (error) {
    throw new BadRequestError(
      `validateGetSingleRoomAvailabilityRequestParams:: ${error.message}`,
    );
  }
  return value;
}

export function validateGetAllRatesForRoomTypeRequestParams(
  params: GetAvailabilityQuery & { room_id?: string | number },
): {
  availabilityParams: GetSingleRoomAvailabilityRequestParams;
  roomId: number | string;
} {
  const availabilityParams =
    validateGetSingleRoomAvailabilityRequestParams(params);

  const roomTypeSchema = Joi.object({
    room_id: Joi.alternatives()
      .try(Joi.number().options({ convert: true }), Joi.string())
      .required()
      .messages({
        'any.required': 'Missing required parameter: room_id',
        'alternatives.match': 'room_id must be a number or string',
      }),
  });

  const { error, value } = roomTypeSchema.validate(params, {
    stripUnknown: true,
  });
  if (error) {
    throw new BadRequestError(
      `validateGetAllRatesForRoomTypeRequestParams:: ${error.message}`,
    );
  }

  return { availabilityParams, roomId: value.room_id };
}

export function validateGetMultiRoomAvailabilityRequestParams(
  params: GetMultiRoomAvailabilityQuery,
): GetAvailabilityRequestParams {
  const schema = Joi.object({
    start_date: Joi.string()
      .pattern(/^\d{4}-\d{2}-\d{2}$/)
      .required()
      .messages({
        'string.pattern.base': 'start_date must be in YYYY-MM-DD format',
        'any.required': 'Missing required parameter: start_date',
      }),
    end_date: Joi.string()
      .pattern(/^\d{4}-\d{2}-\d{2}$/)
      .required()
      .messages({
        'string.pattern.base': 'end_date must be in YYYY-MM-DD format',
        'any.required': 'Missing required parameter: end_date',
      }),
    num_pets: Joi.number()
      .optional()
      .default(0)
      .empty(['', null])
      .options({ convert: true }),
    booking_link: Joi.boolean().optional().default(false),
    promo_code: promoCodeSchema,
  });

  const { error, value } = schema.validate(params, {
    abortEarly: true,
    stripUnknown: true,
  });
  if (error) {
    throw new BadRequestError(
      `validateGetMultiRoomAvailabilityRequestParams:: ${error.message}`,
    );
  }
  return value;
}

export function validateGetWebRoomAvailabilityRequestParams(
  params: Query,
): GetWebAvailabilityRequestParams {
  // Convert business_id to string if it is a number
  if (typeof params.business_id === 'number') {
    params.business_id = String(params.business_id);
  }
  const schema = Joi.object({
    start_date: Joi.string()
      .pattern(/^\d{4}-\d{2}-\d{2}$/)
      .required()
      .messages({
        'string.pattern.base': 'start_date must be in YYYY-MM-DD format',
        'any.required': 'Missing or invalid required parameter: start_date',
      }),
    end_date: Joi.string()
      .pattern(/^\d{4}-\d{2}-\d{2}$/)
      .required()
      .messages({
        'string.pattern.base': 'end_date must be in YYYY-MM-DD format',
        'any.required': 'Missing or invalid required parameter: end_date',
      }),
    business_id: Joi.string().required().messages({
      'any.required': 'Missing or invalid required parameter: business_id',
    }),
    num_adults: Joi.number().required().options({ convert: true }).messages({
      'any.required': 'Missing or invalid required parameter: num_adults',
      'number.base': 'num_adults must be a number',
    }),
    num_children: Joi.number()
      .optional()
      .default(0)
      .empty('')
      .empty(null)
      .options({ convert: true })
      .messages({
        'any.required': 'Missing or invalid required parameter: num_children',
        'number.base': 'num_children must be a number',
      }),
    num_rooms: Joi.number().required().options({ convert: true }).messages({
      'any.required': 'Missing or invalid required parameter: num_rooms',
      'number.base': 'num_rooms must be a number',
    }),
  });

  const { error, value } = schema.validate(params, {
    abortEarly: true,
    stripUnknown: true,
  });
  if (error) {
    throw new BadRequestError(
      `validateGetWebRoomAvailabilityRequestParams:: ${error.message}`,
    );
  }
  return value;
}

export function validateGetRateCalendarRequestParams(
  params: Query,
): GetRateCalendarRequestParams {
  const schema = Joi.object({
    business_id: Joi.string().required().messages({
      'any.required': 'Missing or invalid required parameter: business_id',
    }),
    start_date: Joi.string()
      .pattern(/^\d{4}-\d{2}-\d{2}$/)
      .required()
      .messages({
        'string.pattern.base': 'start_date must be in YYYY-MM-DD format',
        'any.required': 'Missing or invalid required parameter: start_date',
      }),
    end_date: Joi.string()
      .pattern(/^\d{4}-\d{2}-\d{2}$/)
      .required()
      .messages({
        'string.pattern.base': 'end_date must be in YYYY-MM-DD format',
        'any.required': 'Missing or invalid required parameter: end_date',
      }),
  });

  const { error, value } = schema.validate(params, {
    abortEarly: true,
    stripUnknown: true,
  });
  if (error) {
    throw new BadRequestError(
      `validateGetRateCalendarRequestParams:: ${error.message}`,
    );
  }
  return value;
}

export function validateReservationStatusParams(
  params: GetReservationStatusInWordsRequest,
): GetReservationStatusInWordsRequest {
  const bookingIdParam = params.booking_id;
  if (!bookingIdParam) {
    throw new BadRequestError(
      'validateReservationStatusParams:: Missing booking_id',
    );
  }
  if (bookingIdParam.trim().toUpperCase().startsWith('BK')) {
    params.booking_id = bookingIdParam.trim().toUpperCase();
  }
  return params;
}

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

const modifyReservationSchema = Joi.object({
  booking_id: Joi.string().trim().required().messages({
    'any.required': 'modifyReservation: booking_id is required',
    'string.empty': 'modifyReservation: booking_id cannot be empty',
  }),
  check_in: Joi.string().trim().pattern(datePattern).required().messages({
    'any.required': 'modifyReservation: check_in is required',
    'string.pattern.base':
      'modifyReservation: check_in must be in YYYY-MM-DD format',
  }),
  check_out: Joi.string().trim().pattern(datePattern).required().messages({
    'any.required': 'modifyReservation: check_out is required',
    'string.pattern.base':
      'modifyReservation: check_out must be in YYYY-MM-DD format',
  }),
  new_room_type_id: Joi.alternatives()
    .try(Joi.number().integer().options({ convert: true }), Joi.string())
    .optional()
    .empty(['', null])
    .messages({
      'alternatives.match':
        'modifyReservation: new_room_type_id must be a number or string',
    }),
  new_rate_code: Joi.string().trim().empty('').allow(null).optional().messages({
    'string.base': 'modifyReservation: new_rate_code must be a string',
  }),
  room_changed: Joi.boolean().optional(),
  num_pets_to_add: Joi.number().integer().min(1).empty(0).optional().messages({
    'number.base': 'modifyReservation: num_pets_to_add must be a number',
    'number.min': 'modifyReservation: num_pets_to_add must be at least 1',
  }),
  customer_special_request: Joi.string()
    .trim()
    .empty('')
    .allow(null)
    .optional()
    .messages({
      'string.base':
        'modifyReservation: customer_special_request must be a string',
    }),
}).unknown(true);

export function validateModifyReservationRequest(
  body: unknown,
  callerPhoneNumber: string,
): ModifyRoomReservationRequest {
  const { error, value } = modifyReservationSchema.validate(body, {
    abortEarly: false,
  });
  if (error) {
    throw new BadRequestError(error.details.map((d) => d.message).join(', '));
  }
  let bookingId: string = value.booking_id;
  if (bookingId.trim().toUpperCase().startsWith('BK')) {
    bookingId = bookingId.trim().toUpperCase();
  }
  return {
    booking_id: bookingId,
    check_in: value.check_in,
    check_out: value.check_out,
    caller_phone_number: callerPhoneNumber,
    new_room_type_id: value.new_room_type_id,
    new_rate_code: value.new_rate_code,
    room_changed: value.room_changed,
    num_pets_to_add: value.num_pets_to_add,
    customer_special_request: value.customer_special_request,
  };
}

const checkAvailabilityForModificationLiteSchema = Joi.object({
  booking_id: Joi.string().required().messages({
    'any.required':
      'checkAvailabilityForModificationLite: booking_id is required',
    'string.empty':
      'checkAvailabilityForModificationLite: booking_id cannot be empty',
  }),
  start_date: Joi.string().pattern(datePattern).required().messages({
    'any.required':
      'checkAvailabilityForModificationLite: start_date is required',
    'string.pattern.base':
      'checkAvailabilityForModificationLite: start_date must be in YYYY-MM-DD format',
  }),
  end_date: Joi.string().pattern(datePattern).required().messages({
    'any.required':
      'checkAvailabilityForModificationLite: end_date is required',
    'string.pattern.base':
      'checkAvailabilityForModificationLite: end_date must be in YYYY-MM-DD format',
  }),
  room_changed: Joi.boolean().optional(),
}).unknown(true);

export function validateCheckAvailabilityForModificationRequest(
  body: unknown,
  callerPhoneNumber: string,
): ModifyRoomReservationRequest {
  const { error, value } = checkAvailabilityForModificationLiteSchema.validate(
    body,
    { abortEarly: false },
  );
  if (error) {
    throw new BadRequestError(error.details.map((d) => d.message).join(', '));
  }
  return {
    booking_id: value.booking_id,
    check_in: value.start_date,
    check_out: value.end_date,
    caller_phone_number: callerPhoneNumber,
    room_changed: value.room_changed,
  };
}

/**
 * A YYYY-MM-DD string that is a real day. `new Date` rolls "2099-02-30" over
 * to March 1, so the parts are compared back.
 */
function isCalendarDate(value: string): boolean {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const calendarDate = (value: string, helpers: Joi.CustomHelpers) =>
  isCalendarDate(value) ? value : helpers.error('any.invalid');

const checkSisterPropertyAvailabilitySchema = Joi.object({
  start_date: Joi.string()
    .pattern(/^\d{4}-\d{2}-\d{2}$/)
    .custom(calendarDate)
    .required()
    .messages({
      'string.pattern.base': 'start_date must be in YYYY-MM-DD format',
      'any.invalid': 'start_date must be a real calendar date',
      'any.required': 'Missing required parameter: start_date',
    }),
  end_date: Joi.string()
    .pattern(/^\d{4}-\d{2}-\d{2}$/)
    .custom(calendarDate)
    .required()
    .messages({
      'string.pattern.base': 'end_date must be in YYYY-MM-DD format',
      'any.invalid': 'end_date must be a real calendar date',
      'any.required': 'Missing required parameter: end_date',
    }),
  num_adults: Joi.number().required().options({ convert: true }).messages({
    'any.required': 'Missing required parameter: num_adults',
    'number.base': 'num_adults must be a number',
  }),
  num_children: Joi.number()
    .optional()
    .default(0)
    .empty(['', null])
    .options({ convert: true }),
  num_pets: Joi.number()
    .optional()
    .default(0)
    .empty(['', null])
    .options({ convert: true }),
}).unknown(true);

export function validateCheckSisterPropertyAvailabilityRequest(
  body: unknown,
): CheckSisterPropertyAvailabilityRequest {
  const { error, value } = checkSisterPropertyAvailabilitySchema.validate(
    body,
    { abortEarly: true, stripUnknown: true },
  );
  if (error) {
    throw new BadRequestError(
      `validateCheckSisterPropertyAvailabilityRequest:: ${error.message}`,
    );
  }
  return value;
}

const platformPricingSchema = Joi.object({
  tax_rate: Joi.number()
    .min(0)
    .max(1)
    .allow(null)
    .optional()
    .options({ convert: true }),
  pet_fee_incl_tax: Joi.number()
    .min(0)
    .allow(null)
    .optional()
    .options({ convert: true }),
  winback_discount_incl_tax: Joi.number()
    .min(0)
    .allow(null)
    .optional()
    .options({ convert: true }),
}).unknown(true);

/**
 * Validates platform_pricing at entry time (before persist). Returns null for null/undefined.
 * Invalid or out-of-range values throw BadRequestError.
 */
export function validatePlatformPricing(
  value: unknown,
): PlatformPricing | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestError('platform_pricing must be an object or null');
  }
  const { error, value: result } = platformPricingSchema.validate(value, {
    stripUnknown: false,
  });
  if (error) {
    throw new BadRequestError(`platform_pricing: ${error.message}`);
  }
  const out = result as PlatformPricing;
  if (typeof out.tax_rate === 'number') {
    out.tax_rate = roundTaxRate(out.tax_rate);
  }
  return out;
}

/**
 * The fields a booking on an email guest's written confirmation needs on top
 * of a normal booking request: the guest's full name and email for their Mews
 * profile, and the total they were quoted, checked again before booking.
 */
export function validateWrittenConfirmationFields(body: {
  quoted_total?: unknown;
  customer_first_name?: unknown;
  customer_last_name?: unknown;
  customer_email?: unknown;
}): { quotedTotal: number } {
  const schema = Joi.object({
    quoted_total: Joi.number()
      .positive()
      .required()
      .options({ convert: true })
      .messages({
        'any.required':
          'validateWrittenConfirmationFields:: Missing quoted_total, the total the guest was quoted',
        'number.base':
          'validateWrittenConfirmationFields:: quoted_total must be a number',
        'number.positive':
          'validateWrittenConfirmationFields:: quoted_total must be positive',
      }),
    customer_first_name: Joi.string().trim().required().messages({
      'any.required':
        "validateWrittenConfirmationFields:: Missing customer_first_name; ask the guest's full name",
      'string.empty':
        "validateWrittenConfirmationFields:: Missing customer_first_name; ask the guest's full name",
    }),
    customer_last_name: Joi.string().trim().required().messages({
      'any.required':
        "validateWrittenConfirmationFields:: Missing customer_last_name; ask the guest's full name",
      'string.empty':
        "validateWrittenConfirmationFields:: Missing customer_last_name; ask the guest's full name",
    }),
    customer_email: Joi.string().trim().email().required().messages({
      'any.required':
        "validateWrittenConfirmationFields:: Missing customer_email, the guest's email address",
      'string.email':
        'validateWrittenConfirmationFields:: customer_email must be an email address',
    }),
  }).unknown(true);

  const { error, value } = schema.validate(body);
  if (error) {
    throw new BadRequestError(error.message);
  }
  return { quotedTotal: value.quoted_total };
}
