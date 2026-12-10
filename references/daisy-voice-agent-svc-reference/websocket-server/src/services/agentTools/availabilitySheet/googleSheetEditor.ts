import { JWT } from 'google-auth-library';
import { URLSearchParams } from 'node:url';
import config from '../../../config';
import { KpiStat, logKpi } from '../../../utils/kpiLogger';
import {
  parseServiceAccount,
  SheetAccessError,
} from '../dateCheck/googleSheetReader';

const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
const EDIT_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const REQUEST_TIMEOUT_MS = 8000;

/** Rows of cell text, header row first. */
export type TextRows = string[][];

/**
 * `text`: what people see (the agent reads and edits this).
 * `restorable`: formulas as formulas, literal "=..." text with a leading
 * apostrophe, dates as shown, so writing it back (USER_ENTERED) restores the
 * tab as it was.
 */
export type TabRender = 'text' | 'restorable';

export interface SheetEditor {
  /** Each tab whose title is in `tabTitles` (case/space-insensitive), keyed by its real title. */
  readTabsText(
    sheetId: string,
    tabTitles: string[],
    render?: TabRender,
  ): Promise<Record<string, TextRows>>;
  /**
   * Replaces a tab's contents in one write: `rows` from A1, and blanks over
   * any cell of `previous` the new rows don't reach, so a failure can't leave
   * the tab half-cleared.
   */
  replaceTab(
    sheetId: string,
    title: string,
    rows: TextRows,
    previous: TextRows,
  ): Promise<void>;
}

interface SpreadsheetMeta {
  sheets?: { properties?: { title?: string } }[];
}

interface BatchGetResponse {
  valueRanges?: { values?: unknown[][] }[];
}

export function normalizeTabTitle(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

function quoteTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

/** Reads and writes sheets shared with the GOOGLE_SERVICE_ACCOUNT robot as Editor. */
export class GoogleSheetEditor implements SheetEditor {
  private auth: JWT | null = null;

  private client(): JWT {
    if (this.auth) return this.auth;
    const raw = config.GOOGLE_SERVICE_ACCOUNT;
    if (!raw) {
      throw new SheetAccessError('GOOGLE_SERVICE_ACCOUNT is not configured');
    }
    const credentials = parseServiceAccount(raw);
    this.auth = new JWT({
      email: credentials.client_email,
      key: credentials.private_key,
      scopes: [EDIT_SCOPE],
    });
    return this.auth;
  }

  private async call<T>(
    url: string,
    method: 'GET' | 'PUT' = 'GET',
    data?: unknown,
  ): Promise<T> {
    const auth = this.client();
    // Counted before the call so failed attempts are counted too.
    logKpi({
      stat: KpiStat.AgentToolsGoogleSheetsRequest,
      value: 1,
      contextName: `GoogleSheetEditor.${method}`,
    });
    try {
      const res = await auth.request<T>({
        url,
        method,
        data,
        timeout: REQUEST_TIMEOUT_MS,
      });
      return res.data;
    } catch (err) {
      const status = (err as { response?: { status?: number } }).response
        ?.status;
      if (status === 403) {
        throw new SheetAccessError(
          `the sheet is not shared with ${auth.email ?? 'the service account'} as Editor`,
        );
      }
      if (status === 404) {
        throw new SheetAccessError('no Google Sheet exists at this link');
      }
      throw err;
    }
  }

  async readTabsText(
    sheetId: string,
    tabTitles: string[],
    render: TabRender = 'text',
  ): Promise<Record<string, TextRows>> {
    const id = encodeURIComponent(sheetId);
    const meta = await this.call<SpreadsheetMeta>(
      `${SHEETS_API}/${id}?fields=sheets.properties.title`,
    );
    const wanted = new Set(tabTitles.map(normalizeTabTitle));
    const titles = (meta.sheets ?? [])
      .map((s) => s.properties?.title ?? '')
      .filter((t) => wanted.has(normalizeTabTitle(t)));
    if (!titles.length) return {};

    if (render === 'text') {
      return this.batchGet(id, titles, {
        valueRenderOption: 'FORMATTED_VALUE',
      });
    }
    const [formulas, shown] = await Promise.all([
      this.batchGet(id, titles, {
        valueRenderOption: 'FORMULA',
        dateTimeRenderOption: 'FORMATTED_STRING',
      }),
      this.batchGet(id, titles, { valueRenderOption: 'FORMATTED_VALUE' }),
    ]);
    // A cell showing exactly its "=..." text is literal text, not a formula;
    // the apostrophe keeps it literal when written back as USER_ENTERED.
    return Object.fromEntries(
      titles.map((t) => [
        t,
        (formulas[t] ?? []).map((row, i) =>
          row.map((cell, j) =>
            cell.startsWith('=') && shown[t]?.[i]?.[j] === cell
              ? `'${cell}`
              : cell,
          ),
        ),
      ]),
    );
  }

  private async batchGet(
    id: string,
    titles: string[],
    options: Record<string, string>,
  ): Promise<Record<string, TextRows>> {
    const params = new URLSearchParams(options);
    for (const t of titles) params.append('ranges', quoteTitle(t));
    const data = await this.call<BatchGetResponse>(
      `${SHEETS_API}/${id}/values:batchGet?${params.toString()}`,
    );
    return Object.fromEntries(
      titles.map((t, i) => [
        t,
        (data.valueRanges?.[i]?.values ?? []).map((row) =>
          row.map((cell) => (cell == null ? '' : String(cell))),
        ),
      ]),
    );
  }

  async replaceTab(
    sheetId: string,
    title: string,
    rows: TextRows,
    previous: TextRows,
  ): Promise<void> {
    const height = Math.max(rows.length, previous.length);
    const width = Math.max(1, ...[...rows, ...previous].map((r) => r.length));
    const values = Array.from({ length: height }, (_, i) =>
      Array.from({ length: width }, (_, j) => rows[i]?.[j] ?? ''),
    );
    const range = `${quoteTitle(title)}!A1`;
    // USER_ENTERED: Sheets reads "2026-12-24" or "5:00 PM" as a person typing it would.
    await this.call(
      `${SHEETS_API}/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
      'PUT',
      { range, majorDimension: 'ROWS', values },
    );
  }
}
