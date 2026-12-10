import Joi from 'joi';
import { GOOGLE_SHEET_URL } from '../utils/googleSheetUrl';

/**
 * Body for POST /agent-tools/date-check. Shape is checked here; whether the
 * date is real or in the past is answered in the 200 response, so an agent
 * gets an instruction instead of a bare 400.
 */
export const dateCheckSchema = Joi.object({
  sheet_url: Joi.string().trim().pattern(GOOGLE_SHEET_URL).required().messages({
    'any.required': 'sheet_url is required',
    'string.empty': 'sheet_url cannot be empty',
    'string.pattern.base':
      'sheet_url must be a Google Sheets link (https://docs.google.com/spreadsheets/d/...)',
  }),
  date: Joi.string().trim().required().messages({
    'any.required': 'date is required (YYYY-MM-DD)',
    'string.empty': 'date cannot be empty (YYYY-MM-DD)',
  }),
  // Agents often send null for a value they don't have.
  time: Joi.string().trim().empty(['', null]).optional(),
  day_of_week_said: Joi.string().trim().empty(['', null]).optional(),
  fresh: Joi.boolean().optional(),
})
  // Vapi fills a body field named `time` with its own clock ("2:55 PM UTC")
  // when the model leaves it out, so Vapi tools send `requested_time` instead.
  // It wins over `time` when both arrive.
  .rename('requested_time', 'time', { override: true, ignoreUndefined: true });

const MAX_TAB_ROWS = 1000;
const MAX_TAB_COLUMNS = 26;

// Optional for Doss: without it, the hotel's saved availability_sheet_url is used.
const sheetUrl = Joi.string()
  .trim()
  .pattern(GOOGLE_SHEET_URL)
  .empty(['', null])
  .optional()
  .messages({
    'string.pattern.base':
      'sheet_url must be a Google Sheets link (https://docs.google.com/spreadsheets/d/...)',
  });

/** Body for POST /api/agent-tools/availability-sheet/date-check. */
export const availabilitySheetDateCheckSchema = dateCheckSchema.keys({
  sheet_url: sheetUrl,
});

/** Body for POST /api/agent-tools/availability-sheet/read. */
export const availabilitySheetReadSchema = Joi.object({ sheet_url: sheetUrl });

/** Body for POST /api/agent-tools/availability-sheet/write: the whole tab, header row first. */
export const availabilitySheetWriteSchema = Joi.object({
  sheet_url: sheetUrl,
  tab: Joi.string().trim().required().messages({
    'any.required':
      'tab is required (Settings, Hours, Blocked or Special Hours)',
  }),
  // A calendar tab is a few hundred rows of six columns at most; the caps keep
  // one write from building a huge grid in memory.
  rows: Joi.array()
    .items(
      Joi.array()
        .max(MAX_TAB_COLUMNS)
        .items(
          Joi.alternatives().try(
            Joi.string().allow(''),
            Joi.number().custom((v: number) => String(v)),
            Joi.boolean().custom((v: boolean) => String(v)),
            Joi.valid(null).custom(() => ''),
          ),
        ),
    )
    .min(1)
    .max(MAX_TAB_ROWS)
    .required()
    .messages({
      'any.required': 'rows is required: the whole tab, header row first',
      'array.min': 'rows must include at least the header row',
      'array.max': `rows can hold at most ${MAX_TAB_ROWS} rows of at most ${MAX_TAB_COLUMNS} cells`,
    }),
});
