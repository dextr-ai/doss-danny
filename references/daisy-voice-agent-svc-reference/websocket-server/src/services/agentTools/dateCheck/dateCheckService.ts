import { sheetIdFromUrl } from '../../../utils/googleSheetUrl';
import { KpiStat, logKpi } from '../../../utils/kpiLogger';
import logger from '../../../utils/logger';
import {
  checkDate,
  DateCheckRequest,
  DateCheckResult,
  nowIn,
} from './dateCheck';
import {
  GoogleSheetReader,
  SheetAccessError,
  SheetReader,
} from './googleSheetReader';
import {
  parseSheetCalendar,
  SHEET_TABS,
  SheetCalendarResult,
} from './sheetCalendar';

export interface DateCheckInput extends DateCheckRequest {
  sheet_url: string;
  /** Skip the 30 s sheet cache (an agent checking its own edit). */
  fresh?: boolean;
}

/** Sheet edits show up within this many ms; keeps calls fast and well under Google's read quota. */
export const SHEET_CACHE_MS = 30_000;

const UNAVAILABLE_INSTRUCTION =
  "The date can't be checked right now. Do NOT guess or say whether the date is open or closed. " +
  'Tell the guest you will have the team confirm the date, and pass on their request through your usual message or callback flow.';

interface CacheEntry {
  at: number;
  result: Promise<SheetCalendarResult>;
}

export class DateCheckService {
  private cache = new Map<string, CacheEntry>();

  constructor(
    private reader: SheetReader = new GoogleSheetReader(),
    private clock: () => Date = () => new Date(),
  ) {}

  async check(input: DateCheckInput): Promise<DateCheckResult> {
    const sheetId = sheetIdFromUrl(input.sheet_url);
    if (!sheetId)
      return this.unavailable(input.sheet_url, [
        'sheet_url is not a Google Sheets link',
      ]);

    let parsed: SheetCalendarResult;
    try {
      parsed = await this.calendar(sheetId, input.fresh === true);
    } catch (err) {
      if (err instanceof SheetAccessError) {
        return this.unavailable(input.sheet_url, [err.message]);
      }
      logger.error(`date-check: reading sheet ${sheetId} failed`, err);
      return this.unavailable(input.sheet_url, [
        'the sheet could not be read (Google error)',
      ]);
    }
    if (!parsed.ok) return this.unavailable(input.sheet_url, parsed.problems);

    const { calendar } = parsed;
    return checkDate(calendar, input, nowIn(calendar.timezone, this.clock()));
  }

  /** Concurrent and repeated calls for one sheet share a read; failed reads aren't kept. */
  /** Drops the cached copy of a sheet (after an edit). */
  forget(sheetId: string): void {
    this.cache.delete(sheetId);
  }

  private calendar(
    sheetId: string,
    fresh = false,
  ): Promise<SheetCalendarResult> {
    const now = this.clock().getTime();
    const hit = this.cache.get(sheetId);
    if (!fresh && hit && now - hit.at < SHEET_CACHE_MS) return hit.result;
    const result = this.reader
      .readTabs(sheetId, Object.values(SHEET_TABS))
      .then(parseSheetCalendar);
    this.cache.set(sheetId, { at: now, result });
    result.catch(() => {
      if (this.cache.get(sheetId)?.result === result)
        this.cache.delete(sheetId);
    });
    return result;
  }

  private unavailable(sheetUrl: string, problems: string[]): DateCheckResult {
    logger.warn(
      `date-check unavailable for ${sheetUrl}: ${problems.join('; ')}`,
    );
    logKpi({
      stat: KpiStat.AgentToolsDateCheckUnavailable,
      value: 1,
      contextName: 'DateCheckService.check',
      contextId: sheetIdFromUrl(sheetUrl) ?? undefined,
    });
    return {
      status: 'CHECK_UNAVAILABLE',
      problems,
      instruction: UNAVAILABLE_INSTRUCTION,
    };
  }
}

export const dateCheckService = new DateCheckService();
