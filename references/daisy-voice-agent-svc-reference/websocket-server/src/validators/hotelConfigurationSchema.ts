import Joi from 'joi';
import { TEXT_SESSION_TYPES } from '../dtos/enum/SessionType';
import { normalizeNamedContactTerm } from '../services/callForwarding/callForwardingHelper';
import { DiscountType } from '../types/discount';
import {
  BUSINESS_INQUIRY_SMS_RECIPIENTS_MAX,
  CallForwardingNamedContact,
  CODE_SMS_INSTRUCTIONS_MAX,
  DepositType,
  DoorLockSourceOfTruth,
  EMERGENCY_PHONE_ALERT_MESSAGE_MAX,
  EMERGENCY_PHONE_ALERT_SUMMARY_PLACEHOLDER,
  GuestVerificationMethod,
  LockboxBalancePolicy,
  LockboxLogProvider,
  LOYAL_GUEST_MAX_MIN_STAYS,
  MAX_SISTER_PROPERTIES,
  MAX_SISTER_PROPERTY_TIMEOUT_MS,
  MIN_SISTER_PROPERTY_TIMEOUT_MS,
  NAMED_CONTACT_NAME_MAX,
  NAMED_CONTACTS_MAX,
  PARKING_REGISTRATION_URL_MAX,
  ReservationDatePolicyType,
  ROOM_NUMBER_OVERRIDE_NAME_MAX,
  ROOM_NUMBER_OVERRIDE_VALUE_MAX,
  ROOM_NUMBER_OVERRIDES_MAX,
  SAME_DAY_BOOKING_PHONE_ALERT_MESSAGE_MAX,
  TRANSFER_FALLBACK_MESSAGE_MAX,
  URGENT_ALERT_BACKUP_CONTACTS_MAX,
  URGENT_ALERT_MAX_MANAGER_ATTEMPTS,
} from '../types/hotelConfiguration';
import { PetFeeStrategyType } from '../types/petFeeStrategy';
import { GOOGLE_SHEET_URL } from '../utils/googleSheetUrl';

const TEXT_SESSION_TYPES_MESSAGE = `door_lock_config.text_session_types must be a list of ${TEXT_SESSION_TYPES.join(', ')}`;

const initialDepositTierSchema = Joi.object({
  min_nights: Joi.number().integer().min(1).required(),
  max_nights: Joi.number().integer().min(1).optional().allow(null),
  deposit_type: Joi.string()
    .valid(
      DepositType.FIRST_NIGHT_PLUS_TAX,
      DepositType.FIRST_NIGHT_PLUS_TAX_PLUS_FEE,
      DepositType.PERCENTAGE,
      DepositType.FLAT,
    )
    .required(),
  value: Joi.when('deposit_type', {
    switch: [
      {
        is: DepositType.PERCENTAGE,
        then: Joi.number().min(0).max(100).required(),
      },
      {
        is: DepositType.FLAT,
        then: Joi.number().min(0).required(),
      },
    ],
    otherwise: Joi.optional(),
  }),
}).options({ stripUnknown: true });

// Payment configuration schema
const createPaymentConfigurationSchema = Joi.object({
  auto_charge_days_before: Joi.number()
    .integer()
    .min(0)
    .optional()
    .allow(null)
    .messages({
      'number.base': 'auto_charge_days_before must be a number',
      'number.integer': 'auto_charge_days_before must be an integer',
      'number.min': 'auto_charge_days_before must be a non-negative number',
    }),
  auto_charge_time: Joi.string()
    .pattern(/^([01]\d|2[0-3]):([0-5]\d):([0-5]\d)$/)
    .optional()
    .allow(null)
    .messages({
      'string.base': 'auto_charge_time must be a string',
      'string.pattern.base':
        'auto_charge_time must be in HH:MM:SS format (24-hour)',
    }),
  charge_at_booking: Joi.boolean().optional().allow(null).messages({
    'boolean.base': 'charge_at_booking must be a boolean',
  }),
}).options({ stripUnknown: true });

const updatePaymentConfigurationSchema = Joi.object({
  auto_charge_days_before: Joi.number()
    .integer()
    .min(0)
    .optional()
    .allow(null)
    .messages({
      'number.base': 'auto_charge_days_before must be a number',
      'number.integer': 'auto_charge_days_before must be an integer',
      'number.min': 'auto_charge_days_before must be a non-negative number',
    }),
  auto_charge_time: Joi.string()
    .pattern(/^([01]\d|2[0-3]):([0-5]\d):([0-5]\d)$/)
    .optional()
    .allow(null)
    .messages({
      'string.base': 'auto_charge_time must be a string',
      'string.pattern.base':
        'auto_charge_time must be in HH:MM:SS format (24-hour)',
    }),
  charge_at_booking: Joi.boolean().optional().allow(null).messages({
    'boolean.base': 'charge_at_booking must be a boolean',
  }),
}).options({ stripUnknown: true });

const createSameDayBookingConfigurationSchema = Joi.object({
  cutoff_time: Joi.string()
    .pattern(/^([01]\d|2[0-3]):([0-5]\d)$/)
    .optional()
    .allow(null)
    .messages({
      'string.base': 'cutoff_time must be a string',
      'string.pattern.base': 'cutoff_time must be in HH:MM format (24-hour)',
    }),
  allow_same_day_checkin: Joi.boolean().optional().allow(null).messages({
    'boolean.base': 'allow_same_day_checkin must be a boolean',
  }),
  transfer_to_manager_for_same_day: Joi.boolean()
    .optional()
    .allow(null)
    .messages({
      'boolean.base': 'transfer_to_manager_for_same_day must be a boolean',
    }),
}).options({ stripUnknown: true });

const updateSameDayBookingConfigurationSchema = Joi.object({
  cutoff_time: Joi.string()
    .pattern(/^([01]\d|2[0-3]):([0-5]\d)$/)
    .optional()
    .allow(null)
    .messages({
      'string.base': 'cutoff_time must be a string',
      'string.pattern.base': 'cutoff_time must be in HH:MM format (24-hour)',
    }),
  allow_same_day_checkin: Joi.boolean().optional().allow(null).messages({
    'boolean.base': 'allow_same_day_checkin must be a boolean',
  }),
  transfer_to_manager_for_same_day: Joi.boolean()
    .optional()
    .allow(null)
    .messages({
      'boolean.base': 'transfer_to_manager_for_same_day must be a boolean',
    }),
}).options({ stripUnknown: true });

// Room configuration schema
const roomConfigSchema = Joi.object().pattern(
  Joi.string(),
  Joi.object({
    room_number: Joi.string().required().messages({
      'string.base': 'room_number must be a string',
      'any.required': 'room_number is required',
    }),
    door_code: Joi.string().required().messages({
      'string.base': 'door_code must be a string',
      'any.required': 'door_code is required',
    }),
  }),
);

// Onboarding SMS configuration schema for create
const createOnboardingSmsConfigurationSchema = Joi.object({
  enabled: Joi.boolean().required().messages({
    'boolean.base': 'enabled must be a boolean',
    'any.required': 'enabled is required',
  }),
  message_template: Joi.string().required().messages({
    'string.base': 'message_template must be a string',
    'string.empty': 'message_template cannot be empty',
    'any.required': 'message_template is required',
  }),
  check_in_time: Joi.string()
    .pattern(/^([01]\d|2[0-3]):([0-5]\d)$/)
    .optional()
    .allow(null)
    .messages({
      'string.base': 'check_in_time must be a string',
      'string.pattern.base': 'check_in_time must be in HH:MM format (24-hour)',
    }),
  check_out_time: Joi.string()
    .pattern(/^([01]\d|2[0-3]):([0-5]\d)$/)
    .optional()
    .allow(null)
    .messages({
      'string.base': 'check_out_time must be a string',
      'string.pattern.base': 'check_out_time must be in HH:MM format (24-hour)',
    }),
  contact_phone: Joi.string().optional().allow(null).messages({
    'string.base': 'contact_phone must be a string',
  }),
  urgent_contact_phone: Joi.string().optional().allow(null).messages({
    'string.base': 'urgent_contact_phone must be a string',
  }),
  room_config: roomConfigSchema.required().messages({
    'object.base': 'room_config must be an object',
    'any.required': 'room_config is required',
  }),
}).options({ stripUnknown: true });

// Onboarding SMS configuration schema for update
const updateOnboardingSmsConfigurationSchema = Joi.object({
  enabled: Joi.boolean().optional().messages({
    'boolean.base': 'enabled must be a boolean',
  }),
  message_template: Joi.string().optional().messages({
    'string.base': 'message_template must be a string',
    'string.empty': 'message_template cannot be empty',
  }),
  check_in_time: Joi.string()
    .pattern(/^([01]\d|2[0-3]):([0-5]\d)$/)
    .optional()
    .allow(null)
    .messages({
      'string.base': 'check_in_time must be a string',
      'string.pattern.base': 'check_in_time must be in HH:MM format (24-hour)',
    }),
  check_out_time: Joi.string()
    .pattern(/^([01]\d|2[0-3]):([0-5]\d)$/)
    .optional()
    .allow(null)
    .messages({
      'string.base': 'check_out_time must be a string',
      'string.pattern.base': 'check_out_time must be in HH:MM format (24-hour)',
    }),
  contact_phone: Joi.string().optional().allow(null).messages({
    'string.base': 'contact_phone must be a string',
  }),
  urgent_contact_phone: Joi.string().optional().allow(null).messages({
    'string.base': 'urgent_contact_phone must be a string',
  }),
  room_config: roomConfigSchema.optional().messages({
    'object.base': 'room_config must be an object',
  }),
}).options({ stripUnknown: true });

const lengthOfStayDiscountRuleSchema = Joi.object({
  unit_group_ids: Joi.array()
    .items(
      Joi.number().integer().messages({
        'number.base': 'each unit_group_id must be a number',
        'number.integer': 'each unit_group_id must be an integer',
      }),
    )
    .optional()
    .messages({
      'array.base': 'unit_group_ids must be an array',
    }),
  min_occupancy: Joi.number().integer().min(1).optional().messages({
    'number.base': 'min_occupancy must be a number',
    'number.integer': 'min_occupancy must be an integer',
    'number.min': 'min_occupancy must be at least 1',
  }),
  max_occupancy: Joi.number().integer().min(1).optional().allow(null).messages({
    'number.base': 'max_occupancy must be a number',
    'number.integer': 'max_occupancy must be an integer',
    'number.min': 'max_occupancy must be at least 1',
  }),
  min_nights: Joi.number().integer().required().min(1).messages({
    'number.base': 'min_nights must be a number',
    'number.integer': 'min_nights must be an integer',
    'any.required': 'min_nights is required',
    'number.min': 'min_nights must be at least 1',
  }),
  max_nights: Joi.number().integer().required().min(1).allow(null).messages({
    'number.base': 'max_nights must be a number',
    'number.integer': 'max_nights must be an integer',
    'any.required': 'max_nights is required',
    'number.min': 'max_nights must be at least 1',
  }),
  stay_days_of_week: Joi.array()
    .items(
      Joi.number().integer().min(0).max(6).messages({
        'number.base': 'each stay_days_of_week entry must be a number',
        'number.integer': 'each stay_days_of_week entry must be an integer',
        'number.min':
          'stay_days_of_week entries must be between 0 (Sunday) and 6 (Saturday)',
        'number.max':
          'stay_days_of_week entries must be between 0 (Sunday) and 6 (Saturday)',
      }),
    )
    .unique()
    .optional()
    .messages({
      'array.base': 'stay_days_of_week must be an array',
      'array.unique': 'stay_days_of_week must not repeat a day',
    }),
  excluded_night_ranges: Joi.array()
    .items(
      Joi.object({
        start_date: Joi.string()
          .pattern(/^\d{4}-\d{2}-\d{2}$/)
          .required()
          .messages({
            'string.pattern.base':
              'excluded_night_ranges start_date must be YYYY-MM-DD',
            'any.required': 'excluded_night_ranges start_date is required',
          }),
        end_date: Joi.string()
          .pattern(/^\d{4}-\d{2}-\d{2}$/)
          .required()
          .messages({
            'string.pattern.base':
              'excluded_night_ranges end_date must be YYYY-MM-DD',
            'any.required': 'excluded_night_ranges end_date is required',
          }),
      }).custom((range, helpers) =>
        range.start_date > range.end_date
          ? helpers.message({
              custom:
                'excluded_night_ranges start_date must be on or before end_date',
            })
          : range,
      ),
    )
    .optional()
    .messages({
      'array.base': 'excluded_night_ranges must be an array',
    }),
  max_stay_nights: Joi.number()
    .integer()
    .min(1)
    .optional()
    .allow(null)
    .messages({
      'number.base': 'max_stay_nights must be a number',
      'number.integer': 'max_stay_nights must be an integer',
      'number.min': 'max_stay_nights must be at least 1',
    }),
  discount_type: Joi.string()
    .valid(DiscountType.FLAT, DiscountType.PERCENTAGE)
    .required()
    .messages({
      'any.only': 'discount_type must be either flat or percentage',
      'any.required': 'discount_type is required',
    }),
  discount_value: Joi.number()
    .min(0)
    .when('discount_type', {
      is: DiscountType.PERCENTAGE,
      then: Joi.number().max(100).messages({
        'number.max':
          'discount_value must be at most 100 for percentage discounts',
      }),
    })
    .required()
    .messages({
      'number.base': 'discount_value must be a number',
      'number.min': 'discount_value must be at least 0',
      'any.required': 'discount_value is required',
    }),
});

const createLengthOfStayDiscountPolicySchema = Joi.object({
  enabled: Joi.boolean().required().messages({
    'boolean.base': 'enabled must be a boolean',
    'any.required': 'enabled is required',
  }),
  rules: Joi.array()
    .items(lengthOfStayDiscountRuleSchema)
    .required()
    .min(1)
    .messages({
      'array.base': 'rules must be an array',
      'array.min': 'rules must have at least one item',
      'object.base': 'rules must be an array of objects',
      'array.required': 'rules is required',
    }),
}).options({ stripUnknown: true });

const updateLengthOfStayDiscountPolicySchema = Joi.object({
  enabled: Joi.boolean().optional().messages({
    'boolean.base': 'enabled must be a boolean',
  }),
  rules: Joi.array()
    .items(lengthOfStayDiscountRuleSchema)
    .optional()
    .allow(null)
    .messages({
      'array.base': 'rules must be an array',
      'array.min': 'rules must have at least one item',
      'object.base': 'rules must be an array of objects',
    }),
}).options({ stripUnknown: true });

const petFeeRoomTypeRuleSchema = Joi.object({
  room_type_ids: Joi.array().items(Joi.string()).min(1).required().messages({
    'array.base': 'room_type_ids must be an array',
    'array.min': 'room_type_ids must have at least one item',
    'any.required': 'room_type_ids is required',
  }),
  strategy: Joi.string()
    .valid(
      PetFeeStrategyType.PerNightPerPet,
      PetFeeStrategyType.PerNight,
      PetFeeStrategyType.FlatFee,
      PetFeeStrategyType.PerNightPerPetWithDiscountedUnits,
      PetFeeStrategyType.PerPetFlatFee,
    )
    .required()
    .messages({
      'string.base': 'strategy must be a string',
      'any.only':
        'strategy must be per_night_per_pet, per_night, flat_fee, per_night_per_pet_with_discounted_units or per_pet_flat_fee',
      'any.required': 'strategy is required',
    }),
  fee_amount: Joi.number().min(0).required().messages({
    'number.base': 'fee_amount must be a number',
    'number.min': 'fee_amount must be non-negative',
    'any.required': 'fee_amount is required',
  }),
  max_pets_per_room: Joi.number()
    .integer()
    .min(1)
    .optional()
    .allow(null)
    .messages({
      'number.base': 'max_pets_per_room must be a number',
      'number.integer': 'max_pets_per_room must be an integer',
      'number.min': 'max_pets_per_room must be at least 1',
    }),
}).options({ stripUnknown: true });

const createPetFeeConfigurationSchema = Joi.object({
  strategy: Joi.string()
    .valid(
      PetFeeStrategyType.PerNightPerPet,
      PetFeeStrategyType.FlatFee,
      PetFeeStrategyType.PerNightPerPetWithDiscountedUnits,
      PetFeeStrategyType.PerPetFlatFee,
    )
    .required()
    .messages({
      'string.base': 'strategy must be a string',
      'any.only':
        'strategy must be per_night_per_pet, flat_fee, per_night_per_pet_with_discounted_units or per_pet_flat_fee',
      'any.required': 'strategy is required',
    }),
  fee_amount: Joi.number().min(0).required().messages({
    'number.base': 'fee_amount must be a number',
    'number.min': 'fee_amount must be non-negative',
    'any.required': 'fee_amount is required',
  }),
  max_pets_per_room: Joi.number()
    .integer()
    .min(1)
    .optional()
    .allow(null)
    .messages({
      'number.base': 'max_pets_per_room must be a number',
      'number.integer': 'max_pets_per_room must be an integer',
      'number.min': 'max_pets_per_room must be at least 1',
    }),
  discounted_fee_amount: Joi.number().min(0).optional().allow(null).messages({
    'number.base': 'discounted_fee_amount must be a number',
    'number.min': 'discounted_fee_amount must be non-negative',
  }),
  discounted_unit_group_ids: Joi.array()
    .items(
      Joi.number().integer().messages({
        'number.base': 'each discounted_unit_group_id must be a number',
        'number.integer': 'each discounted_unit_group_id must be an integer',
      }),
    )
    .optional()
    .messages({
      'array.base': 'discounted_unit_group_ids must be an array',
    }),
  room_type_overrides: Joi.array()
    .items(petFeeRoomTypeRuleSchema)
    .optional()
    .messages({
      'array.base': 'room_type_overrides must be an array',
    }),
  mews_pet_product_id: Joi.string().optional().allow(null).messages({
    'string.base': 'mews_pet_product_id must be a string',
  }),
  cloudbeds_item_id: Joi.string().trim().optional().allow(null).messages({
    'string.base': 'cloudbeds_item_id must be a string',
  }),
}).options({ stripUnknown: true });

const updatePetFeeConfigurationSchema = Joi.object({
  strategy: Joi.string()
    .valid(
      PetFeeStrategyType.PerNightPerPet,
      PetFeeStrategyType.FlatFee,
      PetFeeStrategyType.PerNightPerPetWithDiscountedUnits,
      PetFeeStrategyType.PerPetFlatFee,
    )
    .optional()
    .messages({
      'string.base': 'strategy must be a string',
      'any.only':
        'strategy must be per_night_per_pet, flat_fee, per_night_per_pet_with_discounted_units or per_pet_flat_fee',
    }),
  fee_amount: Joi.number().min(0).optional().messages({
    'number.base': 'fee_amount must be a number',
    'number.min': 'fee_amount must be non-negative',
  }),
  max_pets_per_room: Joi.number()
    .integer()
    .min(1)
    .optional()
    .allow(null)
    .messages({
      'number.base': 'max_pets_per_room must be a number',
      'number.integer': 'max_pets_per_room must be an integer',
      'number.min': 'max_pets_per_room must be at least 1',
    }),
  discounted_fee_amount: Joi.number().min(0).optional().allow(null).messages({
    'number.base': 'discounted_fee_amount must be a number',
    'number.min': 'discounted_fee_amount must be non-negative',
  }),
  discounted_unit_group_ids: Joi.array()
    .items(
      Joi.number().integer().messages({
        'number.base': 'each discounted_unit_group_id must be a number',
        'number.integer': 'each discounted_unit_group_id must be an integer',
      }),
    )
    .optional()
    .messages({
      'array.base': 'discounted_unit_group_ids must be an array',
    }),
  room_type_overrides: Joi.array()
    .items(petFeeRoomTypeRuleSchema)
    .optional()
    .messages({
      'array.base': 'room_type_overrides must be an array',
    }),
  mews_pet_product_id: Joi.string().optional().allow(null).messages({
    'string.base': 'mews_pet_product_id must be a string',
  }),
  cloudbeds_item_id: Joi.string().trim().optional().allow(null).messages({
    'string.base': 'cloudbeds_item_id must be a string',
  }),
}).options({ stripUnknown: true });

/** "HH:MM" 24-hour hotel-local times; `end` before `start` spans midnight. */
const timeRangeSchema = Joi.object({
  start: Joi.string()
    .pattern(/^([01]\d|2[0-3]):([0-5]\d)$/)
    .required()
    .messages({
      'string.base': 'time_range.start must be a string',
      'string.pattern.base':
        'time_range.start must be in HH:MM format (24-hour)',
      'any.required': 'time_range.start is required',
    }),
  end: Joi.string()
    .pattern(/^([01]\d|2[0-3]):([0-5]\d)$/)
    .required()
    .messages({
      'string.base': 'time_range.end must be a string',
      'string.pattern.base': 'time_range.end must be in HH:MM format (24-hour)',
      'any.required': 'time_range.end is required',
    }),
}).messages({
  'object.base': 'time_range must be an object',
});

// Call forwarding rule schema
const callForwardingRuleSchema = Joi.object({
  priority: Joi.number().integer().min(0).required().messages({
    'number.base': 'priority must be a number',
    'number.integer': 'priority must be an integer',
    'number.min': 'priority must be at least 0',
    'any.required': 'priority is required',
  }),
  phone_number: Joi.string()
    .trim()
    .pattern(/^\+[1-9]\d{1,14}$/)
    .required()
    .messages({
      'string.base': 'phone_number must be a string',
      'string.empty': 'phone_number cannot be empty',
      'string.pattern.base':
        'phone_number must be in E.164 format (e.g. +14155551234)',
      'any.required': 'phone_number is required',
    }),
  label: Joi.string().trim().optional().allow(null, '').messages({
    'string.base': 'label must be a string',
  }),
  conditions: Joi.object({
    days_of_week: Joi.array()
      .items(
        Joi.number().integer().min(0).max(6).messages({
          'number.base': 'each day_of_week must be a number',
          'number.integer': 'each day_of_week must be an integer',
          'number.min':
            'day_of_week must be between 0 (Sunday) and 6 (Saturday)',
          'number.max':
            'day_of_week must be between 0 (Sunday) and 6 (Saturday)',
        }),
      )
      .optional()
      .messages({
        'array.base': 'days_of_week must be an array',
      }),
    specific_dates: Joi.array()
      .items(
        Joi.string()
          .pattern(/^\d{4}-\d{2}-\d{2}$/)
          .messages({
            'string.pattern.base':
              'each specific_date must be in YYYY-MM-DD format',
          }),
      )
      .optional()
      .messages({
        'array.base': 'specific_dates must be an array',
      }),
    time_range: timeRangeSchema.optional(),
  })
    .required()
    .messages({
      'object.base': 'conditions must be an object',
      'any.required': 'conditions is required',
    }),
  enabled: Joi.boolean().required().messages({
    'boolean.base': 'enabled must be a boolean',
    'any.required': 'enabled is required',
  }),
}).options({ stripUnknown: true });

const transferFallbackSchema = Joi.object({
  enabled: Joi.boolean().strict().required().messages({
    'boolean.base': 'transfer_fallback.enabled must be true or false',
    'any.required': 'transfer_fallback.enabled is required',
  }),
  message: Joi.string()
    .trim()
    .max(TRANSFER_FALLBACK_MESSAGE_MAX)
    .optional()
    .allow(null, '')
    .messages({
      'string.base': 'transfer_fallback.message must be a string',
      'string.max': `transfer_fallback.message must be at most ${TRANSFER_FALLBACK_MESSAGE_MAX} characters`,
    }),
})
  .optional()
  .allow(null)
  .options({ stripUnknown: true })
  .messages({
    'object.base': 'transfer_fallback must be a JSON object',
  });

const emergencyPhoneAlertSchema = Joi.object({
  enabled: Joi.boolean().strict().required().messages({
    'boolean.base': 'emergency_phone_alert.enabled must be true or false',
    'any.required': 'emergency_phone_alert.enabled is required',
  }),
  message: Joi.string()
    .trim()
    .max(EMERGENCY_PHONE_ALERT_MESSAGE_MAX)
    .custom((value: string, helpers) =>
      value.includes(EMERGENCY_PHONE_ALERT_SUMMARY_PLACEHOLDER)
        ? value
        : helpers.error('string.summaryPlaceholder'),
    )
    .optional()
    .allow(null)
    .messages({
      'string.base': 'emergency_phone_alert.message must be a string',
      'string.empty': 'emergency_phone_alert.message cannot be empty',
      'string.max': `emergency_phone_alert.message must be at most ${EMERGENCY_PHONE_ALERT_MESSAGE_MAX} characters`,
      // Braces escaped: Joi reads {…} in a message as a template reference.
      'string.summaryPlaceholder': `emergency_phone_alert.message must contain ${EMERGENCY_PHONE_ALERT_SUMMARY_PLACEHOLDER.replace(/[{}]/g, '\\$&')}, where the guest's report is read out`,
    }),
  phone_number_id: Joi.string().trim().guid().optional().allow(null).messages({
    'string.base': 'emergency_phone_alert.phone_number_id must be a string',
    'string.guid':
      'emergency_phone_alert.phone_number_id must be the VAPI Phone Number id (a UUID), not a phone number',
  }),
})
  .optional()
  .allow(null)
  .messages({
    'object.base': 'emergency_phone_alert must be a JSON object',
  });

const sameDayBookingPhoneAlertSchema = Joi.object({
  enabled: Joi.boolean().strict().required().messages({
    'boolean.base':
      'same_day_booking_phone_alert.enabled must be true or false',
    'any.required': 'same_day_booking_phone_alert.enabled is required',
  }),
  message: Joi.string()
    .trim()
    .max(SAME_DAY_BOOKING_PHONE_ALERT_MESSAGE_MAX)
    .optional()
    .allow(null)
    .messages({
      'string.base': 'same_day_booking_phone_alert.message must be a string',
      'string.empty': 'same_day_booking_phone_alert.message cannot be empty',
      'string.max': `same_day_booking_phone_alert.message must be at most ${SAME_DAY_BOOKING_PHONE_ALERT_MESSAGE_MAX} characters`,
    }),
  time_range: timeRangeSchema.optional().allow(null),
  phone_number_id: Joi.string().trim().guid().optional().allow(null).messages({
    'string.base':
      'same_day_booking_phone_alert.phone_number_id must be a string',
    'string.guid':
      'same_day_booking_phone_alert.phone_number_id must be the VAPI Phone Number id (a UUID), not a phone number',
  }),
})
  .optional()
  .allow(null)
  .messages({
    'object.base': 'same_day_booking_phone_alert must be a JSON object',
  });

const businessInquirySmsSchema = Joi.object({
  enabled: Joi.boolean().strict().required().messages({
    'boolean.base': 'business_inquiry_sms.enabled must be true or false',
    'any.required': 'business_inquiry_sms.enabled is required',
  }),
  to: Joi.array()
    .items(
      Joi.string()
        .trim()
        .pattern(/^\+[1-9]\d{1,14}$/)
        .messages({
          'string.base': 'business_inquiry_sms.to numbers must be strings',
          'string.empty': 'business_inquiry_sms.to numbers cannot be empty',
          'string.pattern.base':
            'business_inquiry_sms.to numbers must be in E.164 format (e.g. +14155551234)',
        }),
    )
    .unique()
    .max(BUSINESS_INQUIRY_SMS_RECIPIENTS_MAX)
    .when('enabled', {
      is: true,
      then: Joi.array().min(1).required(),
      otherwise: Joi.optional().default([]),
    })
    .messages({
      'array.base': 'business_inquiry_sms.to must be an array of phone numbers',
      'array.unique': 'business_inquiry_sms.to lists a number more than once',
      'array.min':
        'business_inquiry_sms.to needs at least one number when enabled',
      'array.max': `business_inquiry_sms.to can have at most ${BUSINESS_INQUIRY_SMS_RECIPIENTS_MAX} numbers`,
      'any.required':
        'business_inquiry_sms.to needs at least one number when enabled',
    }),
})
  .optional()
  .allow(null)
  .options({ stripUnknown: true })
  .messages({
    'object.base': 'business_inquiry_sms must be a JSON object',
  });

const urgentAlertContactSchema = Joi.object({
  name: Joi.string()
    .trim()
    .max(NAMED_CONTACT_NAME_MAX)
    .required()
    .messages({
      'string.base': 'urgent_alert.backup_contacts[].name must be a string',
      'string.empty': 'urgent_alert.backup_contacts[].name cannot be empty',
      'string.max': `urgent_alert.backup_contacts[].name must be at most ${NAMED_CONTACT_NAME_MAX} characters`,
      'any.required': 'urgent_alert.backup_contacts[].name is required',
    }),
  phone_number: Joi.string()
    .trim()
    .pattern(/^\+[1-9]\d{1,14}$/)
    .required()
    .messages({
      'string.base':
        'urgent_alert.backup_contacts[].phone_number must be a string',
      'string.empty':
        'urgent_alert.backup_contacts[].phone_number cannot be empty',
      'string.pattern.base':
        'urgent_alert.backup_contacts[].phone_number must be in E.164 format (e.g. +14155551234)',
      'any.required': 'urgent_alert.backup_contacts[].phone_number is required',
    }),
}).options({ stripUnknown: true });

const wholeNumber = (field: string, min: number, max: number) =>
  Joi.number()
    .strict()
    .integer()
    .min(min)
    .max(max)
    .optional()
    .allow(null)
    .messages({
      'number.base': `urgent_alert.${field} must be a whole number`,
      'number.integer': `urgent_alert.${field} must be a whole number`,
      'number.min': `urgent_alert.${field} must be at least ${min}`,
      'number.max': `urgent_alert.${field} must be at most ${max}`,
    });

const urgentAlertSchema = Joi.object({
  enabled: Joi.boolean().strict().required().messages({
    'boolean.base': 'urgent_alert.enabled must be true or false',
    'any.required': 'urgent_alert.enabled is required',
  }),
  other_area_hotel_id: Joi.string()
    .trim()
    .guid()
    .optional()
    .allow(null)
    .messages({
      'string.base': 'urgent_alert.other_area_hotel_id must be a string',
      'string.empty': 'urgent_alert.other_area_hotel_id cannot be empty',
      'string.guid':
        'urgent_alert.other_area_hotel_id must be a hotel id (UUID)',
    }),
  backup_contacts: Joi.array()
    .items(urgentAlertContactSchema)
    .unique('phone_number')
    .max(URGENT_ALERT_BACKUP_CONTACTS_MAX)
    .optional()
    .allow(null)
    .messages({
      'array.base': 'urgent_alert.backup_contacts must be a list of people',
      'array.unique':
        'urgent_alert.backup_contacts lists a number more than once',
      'array.max': `urgent_alert.backup_contacts can have at most ${URGENT_ALERT_BACKUP_CONTACTS_MAX} people`,
    }),
  manager_attempts: wholeNumber(
    'manager_attempts',
    1,
    URGENT_ALERT_MAX_MANAGER_ATTEMPTS,
  ),
  retry_minutes: wholeNumber('retry_minutes', 5, 60),
  max_minutes: wholeNumber('max_minutes', 10, 720),
})
  .optional()
  .allow(null)
  .options({ stripUnknown: true })
  .messages({
    'object.base': 'urgent_alert must be a JSON object',
  });

const loyalGuestSchema = Joi.object({
  enabled: Joi.boolean().strict().required().messages({
    'boolean.base': 'loyal_guest.enabled must be true or false',
    'any.required': 'loyal_guest.enabled is required',
  }),
  min_stays: Joi.number()
    .strict()
    .integer()
    .min(1)
    .max(LOYAL_GUEST_MAX_MIN_STAYS)
    .optional()
    .allow(null)
    .messages({
      'number.base': 'loyal_guest.min_stays must be a whole number',
      'number.integer': 'loyal_guest.min_stays must be a whole number',
      'number.min': 'loyal_guest.min_stays must be at least 1',
      'number.max': `loyal_guest.min_stays must be at most ${LOYAL_GUEST_MAX_MIN_STAYS}`,
    }),
  sister_hotel_ids: Joi.array()
    .items(
      // Lowercase, like cross_sell_configuration's hotel_id, so the unique
      // check and the "is it this hotel" check compare like Postgres ids.
      Joi.string().trim().lowercase().guid().messages({
        'string.base':
          'loyal_guest.sister_hotel_ids must be Daisy hotel ids (uuid)',
        'string.empty':
          'loyal_guest.sister_hotel_ids cannot contain a blank id',
        'string.guid':
          'loyal_guest.sister_hotel_ids must be Daisy hotel ids (uuid)',
      }),
    )
    .unique()
    .max(MAX_SISTER_PROPERTIES)
    .optional()
    .allow(null)
    .messages({
      'array.base': 'loyal_guest.sister_hotel_ids must be a list of hotel ids',
      'array.unique':
        'loyal_guest.sister_hotel_ids lists the same hotel more than once',
      'array.max': `loyal_guest.sister_hotel_ids can have at most ${MAX_SISTER_PROPERTIES} hotels`,
    }),
  include_current_stay: Joi.boolean().strict().optional().allow(null).messages({
    'boolean.base': 'loyal_guest.include_current_stay must be true or false',
  }),
})
  .optional()
  .allow(null)
  .options({ stripUnknown: true })
  .messages({
    'object.base': 'loyal_guest must be a JSON object',
  });

const namedContactSchema = Joi.object({
  key: Joi.string()
    .trim()
    .lowercase()
    .pattern(/^[a-z0-9][a-z0-9_-]{0,39}$/)
    .required()
    .messages({
      'string.base': 'named_contacts[].key must be a string',
      'string.empty': 'named_contacts[].key cannot be empty',
      'string.pattern.base':
        'named_contacts[].key must be 1 to 40 letters, digits, "_" or "-" (e.g. "heather")',
      'any.required': 'named_contacts[].key is required',
    }),
  name: Joi.string()
    .trim()
    .max(NAMED_CONTACT_NAME_MAX)
    .required()
    .messages({
      'string.base': 'named_contacts[].name must be a string',
      'string.empty': 'named_contacts[].name cannot be empty',
      'string.max': `named_contacts[].name must be at most ${NAMED_CONTACT_NAME_MAX} characters`,
      'any.required': 'named_contacts[].name is required',
    }),
  phone_number: Joi.string()
    .trim()
    .pattern(/^\+[1-9]\d{1,14}$/)
    .required()
    .messages({
      'string.base': 'named_contacts[].phone_number must be a string',
      'string.empty': 'named_contacts[].phone_number cannot be empty',
      'string.pattern.base':
        'named_contacts[].phone_number must be in E.164 format (e.g. +14155551234)',
      'any.required': 'named_contacts[].phone_number is required',
    }),
  enabled: Joi.boolean().strict().required().messages({
    'boolean.base': 'named_contacts[].enabled must be true or false',
    'any.required': 'named_contacts[].enabled is required',
  }),
  fallback_message: Joi.string()
    .trim()
    .max(TRANSFER_FALLBACK_MESSAGE_MAX)
    .optional()
    .allow(null, '')
    .messages({
      'string.base': 'named_contacts[].fallback_message must be a string',
      'string.max': `named_contacts[].fallback_message must be at most ${TRANSFER_FALLBACK_MESSAGE_MAX} characters`,
    }),
})
  .options({ stripUnknown: true })
  .messages({
    'object.base': 'each named_contacts entry must be a JSON object',
  });

// A requested name must lead to one person, so no key or name may be shared
// between entries (including one entry's key and another's name).
const namedContactsSchema = Joi.array()
  .items(namedContactSchema)
  .max(NAMED_CONTACTS_MAX)
  .custom((contacts: CallForwardingNamedContact[], helpers) => {
    const owner = new Map<string, number>();
    for (const [index, contact] of contacts.entries()) {
      for (const term of new Set([
        normalizeNamedContactTerm(contact.key),
        normalizeNamedContactTerm(contact.name),
      ])) {
        const other = owner.get(term);
        if (other !== undefined && other !== index) {
          return helpers.error('array.namedContactClash', { term });
        }
        owner.set(term, index);
      }
    }
    return contacts;
  })
  .optional()
  .allow(null)
  .messages({
    'array.base': 'named_contacts must be an array',
    'array.max': `named_contacts can have at most ${NAMED_CONTACTS_MAX} people`,
    'array.namedContactClash':
      'named_contacts: "{#term}" is the key or name of more than one person',
  });

const createCallForwardingConfigurationSchema = Joi.object({
  enabled: Joi.boolean().required().messages({
    'boolean.base': 'enabled must be a boolean',
    'any.required': 'enabled is required',
  }),
  default_phone_number: Joi.string()
    .trim()
    .pattern(/^\+[1-9]\d{1,14}$/)
    .required()
    .messages({
      'string.base': 'default_phone_number must be a string',
      'string.empty': 'default_phone_number cannot be empty',
      'string.pattern.base':
        'default_phone_number must be in E.164 format (e.g. +14155551234)',
      'any.required': 'default_phone_number is required',
    }),
  rules: Joi.array().items(callForwardingRuleSchema).required().messages({
    'array.base': 'rules must be an array',
    'any.required': 'rules is required',
  }),
  transfer_fallback: transferFallbackSchema,
  emergency_phone_alert: emergencyPhoneAlertSchema,
  same_day_booking_phone_alert: sameDayBookingPhoneAlertSchema,
  business_inquiry_sms: businessInquirySmsSchema,
  loyal_guest: loyalGuestSchema,
  urgent_alert: urgentAlertSchema,
  named_contacts: namedContactsSchema,
}).options({ stripUnknown: true });

const updateCallForwardingConfigurationSchema = Joi.object({
  enabled: Joi.boolean().optional().messages({
    'boolean.base': 'enabled must be a boolean',
  }),
  default_phone_number: Joi.string()
    .trim()
    .pattern(/^\+[1-9]\d{1,14}$/)
    .optional()
    .messages({
      'string.base': 'default_phone_number must be a string',
      'string.empty': 'default_phone_number cannot be empty',
      'string.pattern.base':
        'default_phone_number must be in E.164 format (e.g. +14155551234)',
    }),
  rules: Joi.array().items(callForwardingRuleSchema).optional().messages({
    'array.base': 'rules must be an array',
  }),
  transfer_fallback: transferFallbackSchema,
  emergency_phone_alert: emergencyPhoneAlertSchema,
  same_day_booking_phone_alert: sameDayBookingPhoneAlertSchema,
  business_inquiry_sms: businessInquirySmsSchema,
  loyal_guest: loyalGuestSchema,
  urgent_alert: urgentAlertSchema,
  named_contacts: namedContactsSchema,
}).options({ stripUnknown: true });

// Hotel configuration schema for both create and update requests
const hotelConfigurationSchema = Joi.object({
  hotel_id: Joi.string()
    .trim()
    .when('$isUpdate', {
      is: true,
      then: Joi.forbidden().messages({
        'any.unknown': 'hotel_id cannot be updated',
      }),
      otherwise: Joi.required().messages({
        'string.base': 'hotel_id must be a string',
        'string.empty': 'hotel_id cannot be empty',
        'any.required': 'hotel_id is required',
      }),
    }),
  payment_configuration: Joi.when('$isUpdate', {
    is: true,
    then: updatePaymentConfigurationSchema.optional().allow(null),
    otherwise: createPaymentConfigurationSchema.optional().allow(null),
  }).messages({
    'object.base': 'payment_configuration must be an object',
  }),
  same_day_booking_configuration: Joi.when('$isUpdate', {
    is: true,
    then: updateSameDayBookingConfigurationSchema.optional().allow(null),
    otherwise: createSameDayBookingConfigurationSchema.optional().allow(null),
  }).messages({
    'object.base': 'same_day_booking_configuration must be an object',
  }),
  reservation_date_policy: Joi.object({
    date_offset_days: Joi.number().integer().min(1).required().messages({
      'number.base': 'date_offset_days must be a number',
      'number.integer': 'date_offset_days must be an integer',
      'number.min': 'date_offset_days must be at least 1',
      'any.required': 'date_offset_days is required',
    }),
    reservation_policy: Joi.string()
      .valid(
        ReservationDatePolicyType.ESCALATE_TO_MANAGER,
        ReservationDatePolicyType.NOT_ALLOWED,
      )
      .required()
      .messages({
        'any.only':
          'reservation_policy must be escalate_to_manager or not_allowed',
        'any.required': 'reservation_policy is required',
      }),
  })
    .optional()
    .allow(null)
    .messages({
      'object.base': 'reservation_date_policy must be an object',
    }),
  onboarding_sms_configuration: Joi.when('$isUpdate', {
    is: true,
    then: updateOnboardingSmsConfigurationSchema.optional().allow(null),
    otherwise: createOnboardingSmsConfigurationSchema.optional().allow(null),
  }).messages({
    'object.base': 'onboarding_sms_configuration must be an object',
  }),
  last_daily_message: Joi.object({
    message_id: Joi.alternatives()
      .try(Joi.number().integer(), Joi.string())
      .required()
      .messages({
        'alternatives.match': 'message_id must be an integer or a string',
        'any.required': 'message_id is required',
      }),
    date: Joi.string().required().messages({
      'string.base': 'date must be a string',
      'string.empty': 'date cannot be empty',
      'any.required': 'date is required',
    }),
  })
    .optional()
    .allow(null)
    .messages({
      'object.base': 'last_daily_message must be a JSON object',
    }),
  discount_settings: Joi.object({
    expiry_days: Joi.number().integer().required().messages({
      'number.base': 'expiry_days must be a number',
      'number.integer': 'expiry_days must be an integer',
      'any.required': 'expiry_days is required',
    }),
    note: Joi.string().required().messages({
      'string.base': 'note must be a string',
      'string.empty': 'note cannot be empty',
      'any.required': 'note is required',
    }),
    discount_type: Joi.string()
      .valid(DiscountType.FLAT, DiscountType.PERCENTAGE)
      .required()
      .messages({
        'any.only': 'discount_type must be either flat or percentage',
        'any.required': 'discount_type is required',
      }),
    discount_value: Joi.number().required().messages({
      'number.base': 'discount_value must be a number',
      'number.integer': 'discount_value must be an integer',
      'any.required': 'discount_value is required',
    }),
  })
    .optional()
    .allow(null)
    .messages({
      'object.base': 'discount_settings must be a JSON object',
    }),
  cancellation_policy: Joi.object({
    cancellation_deadline_days: Joi.number().integer().required().messages({
      'number.base': 'cancellation_deadline_days must be a number',
      'number.integer': 'cancellation_deadline_days must be an integer',
      'any.required': 'cancellation_deadline_days is required',
    }),
  })
    .optional()
    .allow(null)
    .messages({
      'object.base': 'cancellation_policy must be a JSON object',
    }),
  platform_fee_settings: Joi.object({
    active: Joi.boolean().required().messages({
      'boolean.base': 'active must be a boolean',
      'any.required': 'active is required',
    }),
    value: Joi.number().required().messages({
      'number.base': 'value must be a number',
      'number.integer': 'value must be an integer',
      'any.required': 'value is required',
    }),
    type: Joi.string().required().messages({
      'string.base': 'type must be a string',
      'string.empty': 'type cannot be empty',
      'any.required': 'type is required',
    }),
  })
    .optional()
    .allow(null)
    .messages({
      'object.base': 'platform_fee_settings must be a JSON object',
    }),
  sms_agent_enabled: Joi.boolean().optional().messages({
    'boolean.base': 'sms_agent_enabled must be a boolean',
  }),
  negative_sentiment_followup_enabled: Joi.boolean().optional().messages({
    'boolean.base': 'negative_sentiment_followup_enabled must be a boolean',
  }),
  enable_manager_barge_in: Joi.boolean().optional().allow(null).messages({
    'boolean.base': 'enable_manager_barge_in must be a boolean',
  }),
  manager_routing_timeout_seconds: Joi.number()
    .integer()
    .min(1)
    .optional()
    .allow(null)
    .messages({
      'number.base': 'manager_routing_timeout_seconds must be a number',
      'number.integer': 'manager_routing_timeout_seconds must be an integer',
      'number.min': 'manager_routing_timeout_seconds must be at least 1',
    }),
  transcript_agent_url: Joi.string().uri().optional().allow(null, '').messages({
    'string.base': 'transcript_agent_url must be a string',
    'string.uri': 'transcript_agent_url must be a valid URL',
  }),
  escalation_agent_url: Joi.string().uri().optional().allow(null, '').messages({
    'string.base': 'escalation_agent_url must be a string',
    'string.uri': 'escalation_agent_url must be a valid URL',
  }),
  availability_sheet_url: Joi.string()
    .trim()
    .pattern(GOOGLE_SHEET_URL)
    .optional()
    .allow(null, '')
    .messages({
      'string.base': 'availability_sheet_url must be a string',
      'string.pattern.base':
        'availability_sheet_url must be a Google Sheets link (https://docs.google.com/spreadsheets/d/...)',
    }),
  terms_and_policy_config: Joi.alternatives()
    .try(Joi.object().unknown(true), Joi.array().items(Joi.any()))
    .optional()
    .allow(null)
    .messages({
      'alternatives.match':
        'terms_and_policy_config must be a JSON object or array',
    }),
  length_of_stay_discount_policy: Joi.when('$isUpdate', {
    is: true,
    then: updateLengthOfStayDiscountPolicySchema.optional().allow(null),
    otherwise: createLengthOfStayDiscountPolicySchema.optional().allow(null),
  }).messages({
    'object.base': 'length_of_stay_discount_policy must be a JSON object',
  }),
  pet_fee_configuration: Joi.when('$isUpdate', {
    is: true,
    then: updatePetFeeConfigurationSchema.optional().allow(null),
    otherwise: createPetFeeConfigurationSchema.optional().allow(null),
  }).messages({
    'object.base': 'pet_fee_configuration must be a JSON object',
  }),
  pet_policy_configuration: Joi.object({
    pet_friendly_unit_group_ids: Joi.array()
      .items(
        Joi.number().integer().min(1).messages({
          'number.base': 'each pet_friendly_unit_group_id must be a number',
          'number.integer':
            'each pet_friendly_unit_group_id must be an integer',
          'number.min': 'each pet_friendly_unit_group_id must be at least 1',
        }),
      )
      .required()
      .messages({
        'array.base': 'pet_friendly_unit_group_ids must be an array',
        'any.required': 'pet_friendly_unit_group_ids is required',
      }),
  })
    .optional()
    .allow(null)
    .messages({
      'object.base': 'pet_policy_configuration must be a JSON object',
    }),
  processing_fee_percentage: Joi.number()
    .min(0)
    .max(100)
    .optional()
    .allow(null)
    .messages({
      'number.base': 'processing_fee_percentage must be a number',
      'number.min': 'processing_fee_percentage must be at least 0',
      'number.max': 'processing_fee_percentage must be at most 100',
    }),
  initial_deposit_policy: Joi.when('$isUpdate', {
    is: true,
    then: Joi.object({
      enabled: Joi.boolean().optional(),
      tiers: Joi.array().items(initialDepositTierSchema).optional().allow(null),
    })
      .optional()
      .allow(null),
    otherwise: Joi.object({
      enabled: Joi.boolean().required(),
      tiers: Joi.array().items(initialDepositTierSchema).required().min(1),
    })
      .optional()
      .allow(null),
  }).messages({
    'object.base': 'initial_deposit_policy must be a JSON object',
  }),
  rate_code_config: Joi.object({
    // Required as before, except for a hotel quoting its public rate plans,
    // setting only the Cloudbeds tax keys or Mews book_without_payment
    // (Mews ignores `allowed`): StayNTouch reads a missing list as "every rate
    // code" and Opera as "none".
    allowed: Joi.array()
      .items(Joi.string().trim().uppercase())
      .when('public_rate_plans', {
        is: true,
        then: Joi.optional(),
        otherwise: Joi.when('exclude_tax_fee_ids', {
          is: Joi.exist(),
          then: Joi.optional(),
          otherwise: Joi.when('include_tax_fee_ids', {
            is: Joi.exist(),
            then: Joi.optional(),
            otherwise: Joi.when('tax_rounding', {
              is: Joi.exist(),
              then: Joi.optional(),
              otherwise: Joi.when('book_without_payment', {
                is: Joi.exist(),
                then: Joi.optional(),
                otherwise: Joi.required(),
              }),
            }),
          }),
        }),
      })
      .messages({
        'array.base': 'rate_code_config.allowed must be an array of strings',
        'any.required':
          'rate_code_config.allowed is required unless public_rate_plans is true',
      }),
    full_deposit: Joi.array()
      .items(Joi.string().trim().uppercase())
      .optional()
      .messages({
        'array.base':
          'rate_code_config.full_deposit must be an array of strings',
      }),
    public_rate_plans: Joi.boolean().optional().messages({
      'boolean.base': 'rate_code_config.public_rate_plans must be a boolean',
    }),
    exclude_rate_plans: Joi.array()
      .items(Joi.string().trim().min(1))
      .optional()
      .messages({
        'array.base':
          'rate_code_config.exclude_rate_plans must be an array of strings',
        'string.empty':
          'rate_code_config.exclude_rate_plans cannot contain a blank name',
      }),
    promo_codes: Joi.array()
      .items(Joi.string().trim().min(1).max(50))
      .optional()
      .messages({
        'array.base':
          'rate_code_config.promo_codes must be an array of strings',
        'string.empty':
          'rate_code_config.promo_codes cannot contain a blank code',
        'string.max':
          'rate_code_config.promo_codes codes must be at most 50 characters',
      }),
    include_rate_plans: Joi.array()
      .items(Joi.string().trim().min(1))
      .min(1)
      .when('public_rate_plans', {
        is: true,
        then: Joi.optional(),
        otherwise: Joi.forbidden(),
      })
      .messages({
        'array.base':
          'rate_code_config.include_rate_plans must be an array of strings',
        'array.min':
          'rate_code_config.include_rate_plans must name at least one rate plan',
        'string.empty':
          'rate_code_config.include_rate_plans cannot contain a blank name',
        'any.unknown':
          'rate_code_config.include_rate_plans needs public_rate_plans: true',
      }),
    quote_all_rate_plans: Joi.boolean()
      .when('public_rate_plans', {
        is: true,
        then: Joi.optional(),
        otherwise: Joi.forbidden(),
      })
      .messages({
        'boolean.base':
          'rate_code_config.quote_all_rate_plans must be a boolean',
        'any.unknown':
          'rate_code_config.quote_all_rate_plans needs public_rate_plans: true',
      }),
    exclude_tax_fee_ids: Joi.array()
      .items(
        Joi.string()
          .trim()
          .pattern(/^(tax|fee):\d+$/),
      )
      .optional()
      .messages({
        'array.base':
          'rate_code_config.exclude_tax_fee_ids must be an array of strings',
        'string.base':
          "rate_code_config.exclude_tax_fee_ids entries must be 'tax:<taxID>' or 'fee:<feeID>'",
        'string.pattern.base':
          "rate_code_config.exclude_tax_fee_ids entries must be 'tax:<taxID>' or 'fee:<feeID>'",
        'string.empty':
          'rate_code_config.exclude_tax_fee_ids cannot contain a blank id',
      }),
    include_tax_fee_ids: Joi.array()
      .items(
        Joi.string()
          .trim()
          .pattern(/^(tax|fee):\d+$/),
      )
      .optional()
      .messages({
        'array.base':
          'rate_code_config.include_tax_fee_ids must be an array of strings',
        'string.base':
          "rate_code_config.include_tax_fee_ids entries must be 'tax:<taxID>' or 'fee:<feeID>'",
        'string.pattern.base':
          "rate_code_config.include_tax_fee_ids entries must be 'tax:<taxID>' or 'fee:<feeID>'",
        'string.empty':
          'rate_code_config.include_tax_fee_ids cannot contain a blank id',
      }),
    book_without_payment: Joi.object({
      // Kept as written: rates match by short name or name, not uppercased.
      rates: Joi.array().items(Joi.string().trim().min(1)).min(1).required(),
      send_mews_confirmation_email: Joi.boolean().optional(),
    })
      .optional()
      .messages({
        'object.base':
          'rate_code_config.book_without_payment must be an object',
        'array.base':
          'rate_code_config.book_without_payment.rates must be an array of strings',
        'array.min':
          'rate_code_config.book_without_payment.rates must name at least one rate',
        'string.empty':
          'rate_code_config.book_without_payment.rates cannot contain a blank rate',
        'any.required':
          'rate_code_config.book_without_payment.rates is required',
      }),
    tax_rounding: Joi.string()
      .valid('truncate', 'nearest')
      .optional()
      .messages({
        'any.only':
          "rate_code_config.tax_rounding must be 'truncate' or 'nearest'",
        'string.base':
          "rate_code_config.tax_rounding must be 'truncate' or 'nearest'",
      }),
  })
    .optional()
    .allow(null)
    .messages({
      'object.base': 'rate_code_config must be a JSON object',
    }),
  call_forwarding_configuration: Joi.when('$isUpdate', {
    is: true,
    then: updateCallForwardingConfigurationSchema.optional().allow(null),
    otherwise: createCallForwardingConfigurationSchema.optional().allow(null),
  }).messages({
    'object.base': 'call_forwarding_configuration must be a JSON object',
  }),
  followup_payment_link_configuration: Joi.object({
    enabled: Joi.boolean().required().messages({
      'boolean.base':
        'followup_payment_link_configuration.enabled must be a boolean',
      'any.required': 'followup_payment_link_configuration.enabled is required',
    }),
    threshold_check_enabled: Joi.boolean().required().messages({
      'boolean.base':
        'followup_payment_link_configuration.threshold_check_enabled must be a boolean',
      'any.required':
        'followup_payment_link_configuration.threshold_check_enabled is required',
    }),
    min_available_rooms_threshold: Joi.number()
      .integer()
      .min(0)
      .required()
      .messages({
        'number.base':
          'followup_payment_link_configuration.min_available_rooms_threshold must be a number',
        'number.integer':
          'followup_payment_link_configuration.min_available_rooms_threshold must be an integer',
        'number.min':
          'followup_payment_link_configuration.min_available_rooms_threshold must be at least 0',
        'any.required':
          'followup_payment_link_configuration.min_available_rooms_threshold is required',
      }),
    threshold_occupancy_mode: Joi.string()
      .valid('requested', 'default')
      .required()
      .messages({
        'any.only':
          'followup_payment_link_configuration.threshold_occupancy_mode must be requested or default',
        'any.required':
          'followup_payment_link_configuration.threshold_occupancy_mode is required',
      }),
  })
    .optional()
    .allow(null)
    .messages({
      'object.base':
        'followup_payment_link_configuration must be a JSON object',
    }),
  escalation_report_configuration: Joi.object({
    period_hours: Joi.number().integer().min(1).required().messages({
      'number.base': 'period_hours must be a number',
      'number.min': 'period_hours must be at least 1',
      'any.required': 'period_hours is required',
    }),
    reporting_time: Joi.string()
      .pattern(/^([01]\d|2[0-3]):([0-5]\d)$/)
      .required()
      .messages({
        'string.pattern.base': 'reporting_time must be in HH:mm format (24h)',
        'any.required': 'reporting_time is required',
      }),
    cron_window_minutes: Joi.number().integer().min(1).required().messages({
      'number.base': 'cron_window_minutes must be a number',
      'number.min': 'cron_window_minutes must be at least 1',
      'any.required': 'cron_window_minutes is required',
    }),
    reminder_delay_minutes: Joi.number().integer().min(1).required().messages({
      'number.base': 'reminder_delay_minutes must be a number',
      'number.min': 'reminder_delay_minutes must be at least 1',
      'any.required': 'reminder_delay_minutes is required',
    }),
    reminder_resend_count: Joi.number().integer().min(0).required().messages({
      'number.base': 'reminder_resend_count must be a number',
      'number.min': 'reminder_resend_count must be at least 0',
      'any.required': 'reminder_resend_count is required',
    }),
    allowed_emojis: Joi.array()
      .items(Joi.string().trim())
      .min(1)
      .required()
      .messages({
        'array.base': 'allowed_emojis must be an array of emoji strings',
        'array.min': 'allowed_emojis must contain at least one emoji',
        'any.required': 'allowed_emojis is required',
      }),
  })
    .optional()
    .allow(null)
    .messages({
      'object.base': 'escalation_report_configuration must be a JSON object',
    }),
  payment_account_id: Joi.string().trim().optional().allow(null).messages({
    'string.base': 'payment_account_id must be a string',
    'string.empty': 'payment_account_id cannot be empty',
  }),
  dextr_pms_source_id: Joi.string()
    .trim()
    .min(1)
    .optional()
    .allow(null)
    .messages({
      'string.base': 'dextr_pms_source_id must be a string',
      'string.empty': 'dextr_pms_source_id cannot be empty',
      'string.min': 'dextr_pms_source_id cannot be empty',
    }),
  door_lock_config: Joi.object({
    source_of_truth: Joi.string()
      .valid(...Object.values(DoorLockSourceOfTruth))
      .optional()
      .messages({
        'any.only': 'door_lock_config.source_of_truth must be daisy or alfred',
      }),
    door_lock_custom_field: Joi.string().trim().optional().messages({
      'string.base': 'door_lock_config.door_lock_custom_field must be a string',
    }),
    lockbox_log: Joi.object({
      provider: Joi.string()
        .valid(LockboxLogProvider.DROPBOX_EXCEL)
        .required()
        .messages({
          'any.only':
            'door_lock_config.lockbox_log.provider must be dropbox_excel',
          'any.required': 'door_lock_config.lockbox_log.provider is required',
        }),
      shared_link: Joi.string()
        .trim()
        .pattern(/^https:\/\/([a-z0-9-]+\.)*dropbox\.com\//i)
        .required()
        .messages({
          'string.pattern.base':
            'door_lock_config.lockbox_log.shared_link must be a Dropbox shared link (https://www.dropbox.com/...)',
          'any.required':
            'door_lock_config.lockbox_log.shared_link is required',
        }),
    })
      .optional()
      .allow(null)
      .messages({
        'object.base': 'door_lock_config.lockbox_log must be a JSON object',
      }),
    room_number_overrides: Joi.object()
      .pattern(
        Joi.string(),
        Joi.string()
          .trim()
          .min(1)
          .max(ROOM_NUMBER_OVERRIDE_VALUE_MAX)
          .required()
          .messages({
            'string.base':
              'door_lock_config.room_number_overrides values must be strings',
            'string.empty':
              'door_lock_config.room_number_overrides values cannot be blank',
            'string.max': `door_lock_config.room_number_overrides values must be at most ${ROOM_NUMBER_OVERRIDE_VALUE_MAX} characters`,
          }),
      )
      .max(ROOM_NUMBER_OVERRIDES_MAX)
      // Every key matches the pattern, so key rules live here rather than
      // being silently stripped as unknown keys by stripUnknown.
      .custom((value: Record<string, string>, helpers) => {
        const seen = new Set<string>();
        for (const roomName of Object.keys(value)) {
          const normalized = roomName.trim().toLowerCase();
          if (!normalized) {
            return helpers.message({
              custom:
                'door_lock_config.room_number_overrides room names cannot be blank',
            });
          }
          if (normalized.length > ROOM_NUMBER_OVERRIDE_NAME_MAX) {
            return helpers.message({
              custom: `door_lock_config.room_number_overrides room names must be at most ${ROOM_NUMBER_OVERRIDE_NAME_MAX} characters`,
            });
          }
          if (seen.has(normalized)) {
            return helpers.message({
              custom: `door_lock_config.room_number_overrides lists "${roomName.trim()}" more than once (names ignore case and surrounding spaces)`,
            });
          }
          seen.add(normalized);
        }
        return value;
      })
      .optional()
      .allow(null)
      .messages({
        'object.base':
          'door_lock_config.room_number_overrides must be a JSON object of room name to room number',
        'object.max': `door_lock_config.room_number_overrides can have at most ${ROOM_NUMBER_OVERRIDES_MAX} rooms`,
      }),
    lockbox_balance_policy: Joi.string()
      .valid(...Object.values(LockboxBalancePolicy))
      .optional()
      .allow(null)
      .messages({
        'any.only':
          'door_lock_config.lockbox_balance_policy must be refuse or allow_with_note',
        'string.base':
          'door_lock_config.lockbox_balance_policy must be refuse or allow_with_note',
      }),
    code_sms: Joi.object({
      enabled: Joi.boolean().strict().required().messages({
        'boolean.base':
          'door_lock_config.code_sms.enabled must be true or false',
        'any.required': 'door_lock_config.code_sms.enabled is required',
      }),
      instructions: Joi.string()
        .trim()
        .max(CODE_SMS_INSTRUCTIONS_MAX)
        .optional()
        .allow(null, '')
        .messages({
          'string.base':
            'door_lock_config.code_sms.instructions must be a string',
          'string.max': `door_lock_config.code_sms.instructions must be at most ${CODE_SMS_INSTRUCTIONS_MAX} characters`,
        }),
    })
      .optional()
      .allow(null)
      .messages({
        'object.base': 'door_lock_config.code_sms must be a JSON object',
      }),
    guest_verification: Joi.string()
      .valid(...Object.values(GuestVerificationMethod))
      .optional()
      .allow(null)
      .messages({
        'any.only':
          'door_lock_config.guest_verification must be caller_id or sms_code',
        'string.base':
          'door_lock_config.guest_verification must be caller_id or sms_code',
      }),
    email_enabled: Joi.boolean().strict().optional().allow(null).messages({
      'boolean.base': 'door_lock_config.email_enabled must be true or false',
    }),
    text_session_types: Joi.array()
      .items(
        Joi.string()
          .valid(...TEXT_SESSION_TYPES)
          .messages({
            'any.only': TEXT_SESSION_TYPES_MESSAGE,
            'string.base': TEXT_SESSION_TYPES_MESSAGE,
          }),
      )
      .unique()
      .optional()
      .allow(null)
      .messages({
        'array.base': TEXT_SESSION_TYPES_MESSAGE,
        'array.unique':
          'door_lock_config.text_session_types lists a session type more than once',
      }),
    parking_registration_url: Joi.string()
      .trim()
      .max(PARKING_REGISTRATION_URL_MAX)
      .uri({ scheme: ['https'] })
      .optional()
      .allow(null)
      .messages({
        'string.base':
          'door_lock_config.parking_registration_url must be a string',
        'string.empty':
          'door_lock_config.parking_registration_url cannot be blank (use null to remove it)',
        'string.max': `door_lock_config.parking_registration_url must be at most ${PARKING_REGISTRATION_URL_MAX} characters`,
        'string.uri':
          'door_lock_config.parking_registration_url must be an https link',
        'string.uriCustomScheme':
          'door_lock_config.parking_registration_url must be an https link',
      }),
  })
    .optional()
    .allow(null)
    .messages({
      'object.base': 'door_lock_config must be a JSON object',
    }),
  cross_sell_configuration: Joi.object({
    enabled: Joi.boolean().required().messages({
      'boolean.base': 'cross_sell_configuration.enabled must be true or false',
      'any.required': 'cross_sell_configuration.enabled is required',
    }),
    sister_properties: Joi.array()
      .items(
        Joi.object({
          // Lowercase so the unique check and the "is it the calling hotel"
          // check compare like Postgres ids.
          hotel_id: Joi.string().trim().lowercase().guid().required().messages({
            'string.guid':
              'cross_sell_configuration.sister_properties[].hotel_id must be a Daisy hotel id (uuid)',
            'any.required':
              'cross_sell_configuration.sister_properties[].hotel_id is required',
          }),
          name: Joi.string().trim().max(100).required().messages({
            'string.empty':
              'cross_sell_configuration.sister_properties[].name cannot be empty',
            'any.required':
              'cross_sell_configuration.sister_properties[].name is required',
          }),
          distance_miles: Joi.number().min(0).optional().messages({
            'number.base':
              'cross_sell_configuration.sister_properties[].distance_miles must be a number',
            'number.min':
              'cross_sell_configuration.sister_properties[].distance_miles cannot be negative',
          }),
          phone_number: Joi.string()
            .trim()
            .pattern(/^\+?[0-9 ().-]{7,25}$/)
            .optional()
            .messages({
              'string.pattern.base':
                'cross_sell_configuration.sister_properties[].phone_number must be a phone number',
            }),
          website: Joi.string()
            .trim()
            .uri({ scheme: ['http', 'https'] })
            .max(500)
            .optional()
            .messages({
              'string.uri':
                'cross_sell_configuration.sister_properties[].website must be an http(s) URL',
              'string.uriCustomScheme':
                'cross_sell_configuration.sister_properties[].website must be an http(s) URL',
            }),
        }),
      )
      .max(MAX_SISTER_PROPERTIES)
      .unique('hotel_id')
      .required()
      .messages({
        'array.base':
          'cross_sell_configuration.sister_properties must be a list',
        'array.max': `cross_sell_configuration.sister_properties can have at most ${MAX_SISTER_PROPERTIES} hotels`,
        'array.unique':
          'cross_sell_configuration.sister_properties lists the same hotel_id more than once',
        'any.required':
          'cross_sell_configuration.sister_properties is required',
      }),
    check_all_sister_properties: Joi.boolean().optional().messages({
      'boolean.base':
        'cross_sell_configuration.check_all_sister_properties must be true or false',
    }),
    timeout_ms: Joi.number()
      .integer()
      .min(MIN_SISTER_PROPERTY_TIMEOUT_MS)
      .max(MAX_SISTER_PROPERTY_TIMEOUT_MS)
      .optional()
      .messages({
        'number.base': 'cross_sell_configuration.timeout_ms must be a number',
        'number.min': `cross_sell_configuration.timeout_ms must be at least ${MIN_SISTER_PROPERTY_TIMEOUT_MS}`,
        'number.max': `cross_sell_configuration.timeout_ms must be at most ${MAX_SISTER_PROPERTY_TIMEOUT_MS}`,
      }),
  })
    .optional()
    .allow(null)
    .messages({
      'object.base': 'cross_sell_configuration must be a JSON object',
    }),
  use_default_sms_number: Joi.boolean().strict().optional().messages({
    'boolean.base': 'use_default_sms_number must be a boolean',
  }),
  twilio_configuration: Joi.object({
    twilioAccountSid: Joi.string().trim().required().messages({
      'string.empty': 'twilioAccountSid is required',
      'any.required': 'twilioAccountSid is required',
    }),
    twilioAuthToken: Joi.string().trim().required().messages({
      'string.empty': 'twilioAuthToken is required',
      'any.required': 'twilioAuthToken is required',
    }),
  })
    .optional()
    .allow(null)
    .messages({
      'object.base': 'twilio_configuration must be a JSON object',
    }),
  source_code_cancellation_rules: Joi.object({
    block_ota: Joi.array()
      .items(
        Joi.string().trim().min(1).messages({
          'string.base':
            'source_code_cancellation_rules.block_ota entries must be strings',
          'string.empty':
            'source_code_cancellation_rules.block_ota entries cannot be empty',
        }),
      )
      .unique((a: string, b: string) => a.toLowerCase() === b.toLowerCase())
      .optional()
      .messages({
        'array.base':
          'source_code_cancellation_rules.block_ota must be an array of source code strings',
        'array.unique':
          'source_code_cancellation_rules.block_ota lists the same code more than once',
      }),
    transfer_to_desk: Joi.array()
      .items(
        Joi.string().trim().min(1).messages({
          'string.base':
            'source_code_cancellation_rules.transfer_to_desk entries must be strings',
          'string.empty':
            'source_code_cancellation_rules.transfer_to_desk entries cannot be empty',
        }),
      )
      .unique((a: string, b: string) => a.toLowerCase() === b.toLowerCase())
      .optional()
      .messages({
        'array.base':
          'source_code_cancellation_rules.transfer_to_desk must be an array of source code strings',
        'array.unique':
          'source_code_cancellation_rules.transfer_to_desk lists the same code more than once',
      }),
  })
    .custom((value: Record<string, string[]>, helpers) => {
      const blockOta = new Set(
        (value.block_ota ?? []).map((c: string) => c.toLowerCase()),
      );
      const duplicates = (value.transfer_to_desk ?? []).filter((c: string) =>
        blockOta.has(c.toLowerCase()),
      );
      if (duplicates.length > 0) {
        return helpers.error('object.crossArrayDuplicate', {
          dupes: duplicates.join(', '),
        });
      }
      return value;
    })
    .optional()
    .allow(null)
    .options({ stripUnknown: true })
    .messages({
      'object.base':
        'source_code_cancellation_rules must be a JSON object with block_ota and/or transfer_to_desk arrays',
      'object.crossArrayDuplicate':
        'source_code_cancellation_rules has codes in both block_ota and transfer_to_desk: {{#dupes}}',
    }),
  payment_link_expiry_notification: Joi.object({
    enabled: Joi.boolean().required().messages({
      'boolean.base':
        'payment_link_expiry_notification.enabled must be a boolean',
      'any.required': 'payment_link_expiry_notification.enabled is required',
    }),
    recipient_email: Joi.string().email().optional().messages({
      'string.base':
        'payment_link_expiry_notification.recipient_email must be a string',
      'string.email':
        'payment_link_expiry_notification.recipient_email must be a valid email',
    }),
    cc_emails: Joi.array().items(Joi.string().email()).optional().messages({
      'array.base':
        'payment_link_expiry_notification.cc_emails must be an array of emails',
    }),
    send_escalation: Joi.boolean().optional().messages({
      'boolean.base':
        'payment_link_expiry_notification.send_escalation must be a boolean',
    }),
  })
    .optional()
    .allow(null)
    .custom((value, helpers) => {
      if (value?.enabled && !value.recipient_email && !value.send_escalation) {
        return helpers.error('any.needsChannel');
      }
      return value;
    })
    .messages({
      'object.base': 'payment_link_expiry_notification must be a JSON object',
      'any.needsChannel':
        'payment_link_expiry_notification needs recipient_email or send_escalation when enabled',
    }),
  message_email_copy: Joi.object({
    enabled: Joi.boolean().required().messages({
      'boolean.base': 'message_email_copy.enabled must be a boolean',
      'any.required': 'message_email_copy.enabled is required',
    }),
    recipient_email: Joi.string().email().required().messages({
      'string.base': 'message_email_copy.recipient_email must be a string',
      'string.email':
        'message_email_copy.recipient_email must be a valid email',
      'any.required': 'message_email_copy.recipient_email is required',
    }),
    cc_emails: Joi.array().items(Joi.string().email()).optional().messages({
      'array.base': 'message_email_copy.cc_emails must be an array of emails',
    }),
  })
    .optional()
    .allow(null)
    .messages({
      'object.base': 'message_email_copy must be a JSON object',
    }),
  guest_memory_configuration: Joi.object({
    enabled: Joi.boolean().required().messages({
      'boolean.base': 'guest_memory_configuration.enabled must be a boolean',
      'any.required': 'guest_memory_configuration.enabled is required',
    }),
    greet_by_name: Joi.boolean().optional().messages({
      'boolean.base':
        'guest_memory_configuration.greet_by_name must be a boolean',
    }),
    retention_days: Joi.number().integer().min(1).max(730).optional().messages({
      'number.base':
        'guest_memory_configuration.retention_days must be a number',
      'number.integer':
        'guest_memory_configuration.retention_days must be a whole number',
      'number.min':
        'guest_memory_configuration.retention_days must be at least 1',
      'number.max':
        'guest_memory_configuration.retention_days must be at most 730',
    }),
    voice_assistant_id: Joi.string().trim().max(100).optional().allow(null),
  })
    .optional()
    .allow(null)
    .messages({
      'object.base': 'guest_memory_configuration must be a JSON object',
    }),
})
  .custom((value, helpers) => {
    const sourceId = value.dextr_pms_source_id;
    const rules = value.source_code_cancellation_rules;
    if (sourceId && rules) {
      const id = sourceId.toLowerCase();
      const blocked = [
        ...(rules.block_ota ?? []),
        ...(rules.transfer_to_desk ?? []),
      ].map((c: string) => c.toLowerCase());
      if (blocked.includes(id)) {
        return helpers.error('object.sourceIdBlockedBySelf', {
          sourceId,
        });
      }
    }
    return value;
  })
  .options({ stripUnknown: true })
  .messages({
    'object.sourceIdBlockedBySelf':
      'dextr_pms_source_id "{{#sourceId}}" also appears in source_code_cancellation_rules — Dextr would block its own reservations',
  });

export {
  createOnboardingSmsConfigurationSchema,
  createPaymentConfigurationSchema,
  createSameDayBookingConfigurationSchema,
  hotelConfigurationSchema,
  updateOnboardingSmsConfigurationSchema,
  updatePaymentConfigurationSchema,
  updateSameDayBookingConfigurationSchema,
};
