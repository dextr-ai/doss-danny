import { KpiStat, logKpi } from '../../../utils/kpiLogger';
import logger from '../../../utils/logger';
import {
  dateCheckService,
  DateCheckService,
} from '../dateCheck/dateCheckService';
import {
  GoogleSheetReader,
  SheetAccessError,
  SheetReader,
} from '../dateCheck/googleSheetReader';
import { parseSheetCalendar, SHEET_TABS } from '../dateCheck/sheetCalendar';
import {
  GoogleSheetEditor,
  normalizeTabTitle,
  SheetEditor,
  TextRows,
} from './googleSheetEditor';

/** The tabs the date check reads; the only ones these endpoints read or write. */
export const CALENDAR_TABS: string[] = Object.values(SHEET_TABS);

export type SheetWriteResult =
  | {
      ok: true;
      tab: string;
      rows_written: number;
      previous_rows: TextRows;
      message: string;
    }
  | {
      ok: false;
      /** 400 bad request, 422 rows don't parse, 502 Google couldn't be reached or refused. */
      status: 400 | 422 | 502;
      problems: string[];
      message: string;
      /** Only when a bad write could not be undone: the rows to put back. */
      previous_rows?: TextRows;
    };

const NOT_SAVED =
  'Nothing was saved. Fix the problems and write the whole tab again.';

/**
 * Reads and writes the calendar tabs of a property's availability sheet for
 * agents that edit it (Doss). A write is checked with the same parser as the
 * date check first, so a bad row can never reach guests.
 */
export class AvailabilitySheetService {
  constructor(
    private editor: SheetEditor = new GoogleSheetEditor(),
    private reader: SheetReader = new GoogleSheetReader(),
    private dateChecks: Pick<DateCheckService, 'forget'> = dateCheckService,
  ) {}

  private queues = new Map<string, Promise<SheetWriteResult>>();

  /** Every calendar tab as text rows (missing tabs come back empty). */
  async read(sheetId: string): Promise<Record<string, TextRows>> {
    const byTitle = await this.editor.readTabsText(sheetId, CALENDAR_TABS);
    const result = Object.fromEntries(
      CALENDAR_TABS.map((tab) => [
        tab,
        byTitle[this.realTitle(byTitle, tab) ?? ''] ?? [],
      ]),
    );
    return result;
  }

  /**
   * Writes to one sheet run one at a time on this server, so one write's
   * undo can't land on top of another's edit.
   */
  write(
    sheetId: string,
    tab: string,
    rows: TextRows,
  ): Promise<SheetWriteResult> {
    const run = (this.queues.get(sheetId) ?? Promise.resolve()).then(() =>
      this.writeNow(sheetId, tab, rows),
    );
    this.queues.set(sheetId, run);
    void run.then(() => {
      if (this.queues.get(sheetId) === run) this.queues.delete(sheetId);
    });
    return run;
  }

  private async writeNow(
    sheetId: string,
    tab: string,
    rows: TextRows,
  ): Promise<SheetWriteResult> {
    const canonical = CALENDAR_TABS.find(
      (t) => normalizeTabTitle(t) === normalizeTabTitle(tab),
    );
    if (!canonical) {
      return this.refused(sheetId, 400, [
        `tab must be one of ${CALENDAR_TABS.join(', ')} (got "${tab}")`,
      ]);
    }
    let title: string;
    let previous: TextRows;
    try {
      const text = await this.editor.readTabsText(sheetId, CALENDAR_TABS);
      const found = this.realTitle(text, canonical);
      if (found == null) {
        return this.refused(sheetId, 400, [
          `the sheet has no "${canonical}" tab`,
        ]);
      }
      title = found;
      // Formula cells (an undo of previous_rows) only have a value once Google
      // works them out, so those rows are checked by the read-back below,
      // which puts the old rows back if they don't parse.
      if (!rows.some((r) => r.some((c) => c.trimStart().startsWith('=')))) {
        const current = await this.reader.readTabs(sheetId, CALENDAR_TABS);
        const parsed = parseSheetCalendar({ ...current, [title]: rows });
        if (!parsed.ok) return this.refused(sheetId, 422, parsed.problems);
      }
      // Formulas kept, so an undo puts back what was there, not its values.
      previous =
        (await this.editor.readTabsText(sheetId, [title], 'restorable'))[
          title
        ] ?? [];
    } catch (err) {
      return this.failed(
        sheetId,
        'write',
        err,
        refuse(502, [googleProblem(err)]),
      );
    }
    try {
      await this.editor.replaceTab(sheetId, title, rows, previous);
    } catch (err) {
      // Not shared or not found: Google refused it. Anything else (a timeout)
      // may have been applied without an answer.
      if (err instanceof SheetAccessError) {
        return this.failed(sheetId, 'write', err, refuse(502, [err.message]));
      }
      this.dateChecks.forget(sheetId);
      return this.failed(sheetId, 'write', err, {
        ok: false,
        status: 502,
        problems: [googleProblem(err)],
        previous_rows: previous,
        message: `Google Sheets did not confirm the write, so the new rows may or may not be in "${title}". Read the sheet before doing anything else: if your rows are there, run the date checks; if not, write the whole tab again. To undo, write previous_rows back.`,
      });
    }
    this.dateChecks.forget(sheetId);

    // Sheets turns typed text into dates and times by the sheet's locale, so
    // rows that parsed as sent can be stored differently. Read back what the
    // date check will see; if it doesn't parse, put the old rows back.
    let storedText: TextRows;
    let stored: ReturnType<typeof parseSheetCalendar>;
    try {
      storedText =
        (await this.editor.readTabsText(sheetId, [title]))[title] ?? [];
      stored = parseSheetCalendar(
        await this.reader.readTabs(sheetId, CALENDAR_TABS),
      );
    } catch (err) {
      return this.failed(sheetId, 'read-back', err, {
        ok: false,
        status: 502,
        problems: [googleProblem(err)],
        previous_rows: previous,
        message: `The new rows were saved to "${title}", but reading them back to check them failed. Run a date check with "fresh": true on a date you changed. If it doesn't answer as expected, write previous_rows back to "${title}", or escalate.`,
      });
    }
    if (!stored.ok) {
      return this.restore(
        sheetId,
        title,
        previous,
        storedText,
        stored.problems,
      );
    }

    logKpi({
      stat: KpiStat.AgentToolsAvailabilitySheetWritten,
      value: 1,
      contextName: 'AvailabilitySheetService.write',
      contextId: sheetId,
    });
    return {
      ok: true,
      tab: canonical,
      rows_written: Math.max(0, rows.length - 1),
      previous_rows: previous,
      message:
        'Saved. Date checks with "fresh": true see it now; guest-facing agents within 30 seconds.',
    };
  }

  private async restore(
    sheetId: string,
    title: string,
    previous: TextRows,
    storedText: TextRows,
    problems: string[],
  ): Promise<SheetWriteResult> {
    const why = [
      'Google Sheets stored these rows differently from how they were sent, and the date check cannot read them',
      ...problems,
    ];
    try {
      // Another server may have written this tab since; never undo its edit.
      const now =
        (await this.editor.readTabsText(sheetId, [title]))[title] ?? [];
      if (!sameRows(now, storedText)) {
        return this.failed(sheetId, 'restore', null, {
          ok: false,
          status: 502,
          problems: [...why, 'the tab changed again after this write'],
          previous_rows: previous,
          message: `The "${title}" tab was saved but cannot be read, and it has changed since, so nothing was undone. Date checks may answer CHECK_UNAVAILABLE. Read the sheet again and escalate.`,
        });
      }
      await this.editor.replaceTab(sheetId, title, previous, now);
    } catch (err) {
      return this.failed(sheetId, 'restore', err, {
        ok: false,
        status: 502,
        problems: why,
        previous_rows: previous,
        message: `The "${title}" tab was saved but cannot be read, and putting the old rows back failed. Date checks now answer CHECK_UNAVAILABLE. Write previous_rows back to "${title}" now, or escalate.`,
      });
    } finally {
      this.dateChecks.forget(sheetId);
    }
    logKpi({
      stat: KpiStat.AgentToolsAvailabilitySheetWriteRefused,
      value: 1,
      contextName: 'AvailabilitySheetService.restore',
      contextId: sheetId,
    });
    return {
      ...refuse(422, why),
      message:
        'Nothing was kept: the old rows are back. Write dates as YYYY-MM-DD and times like 5:00 PM, then write the whole tab again.',
    };
  }

  private refused(
    sheetId: string,
    status: 400 | 422,
    problems: string[],
  ): SheetWriteResult {
    logKpi({
      stat: KpiStat.AgentToolsAvailabilitySheetWriteRefused,
      value: 1,
      contextName: 'AvailabilitySheetService.write',
      contextId: sheetId,
    });
    return refuse(status, problems);
  }

  /** Logs only the sheet id and the error's kind: Google errors can carry the rows sent. */
  private failed(
    sheetId: string,
    stage: 'write' | 'read-back' | 'restore',
    err: unknown,
    result: SheetWriteResult,
  ): SheetWriteResult {
    logger.error(
      `availability-sheet ${stage} for ${sheetId} failed: ${err == null ? 'the tab changed again after this write' : errorKind(err)}`,
    );
    logKpi({
      stat: KpiStat.AgentToolsAvailabilitySheetWriteFailed,
      value: 1,
      contextName: `AvailabilitySheetService.${stage}`,
      contextId: sheetId,
    });
    return result;
  }

  private realTitle(
    byTitle: Record<string, unknown>,
    canonical: string,
  ): string | null {
    return (
      Object.keys(byTitle).find(
        (t) => normalizeTabTitle(t) === normalizeTabTitle(canonical),
      ) ?? null
    );
  }
}

function refuse(status: 400 | 422 | 502, problems: string[]): SheetWriteResult {
  return { ok: false, status, problems, message: NOT_SAVED };
}

function googleProblem(err: unknown): string {
  return err instanceof SheetAccessError
    ? err.message
    : 'Google Sheets did not answer';
}

/** A log-safe description: our own messages, or just the HTTP status and error name. */
function errorKind(err: unknown): string {
  if (err instanceof SheetAccessError) return err.message;
  const status = (err as { response?: { status?: number } } | null)?.response
    ?.status;
  const name = err instanceof Error ? err.name : typeof err;
  return status != null ? `${name} (HTTP ${status})` : name;
}

function sameRows(a: TextRows, b: TextRows): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export const availabilitySheetService = new AvailabilitySheetService();
