import { JWT } from 'google-auth-library';
import config from '../../../config';
import { SheetCell, SheetTabs } from './sheetCalendar';

const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
const READ_ONLY_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const REQUEST_TIMEOUT_MS = 8000;

/** The sheet exists but this service can't use it; the message says how to fix it. */
export class SheetAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SheetAccessError';
  }
}

export interface SheetReader {
  /** Every tab whose title is in `tabTitles` (others are ignored; missing ones are left out). */
  readTabs(sheetId: string, tabTitles: string[]): Promise<SheetTabs>;
}

interface SpreadsheetMeta {
  sheets?: { properties?: { title?: string } }[];
}

interface BatchGetResponse {
  valueRanges?: { values?: SheetCell[][] }[];
}

function normalizeTitle(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

/**
 * The service-account key from the env. ECS env files keep quotes literally,
 * so a value pasted as '{...}' or "{...}" is unwrapped before parsing.
 */
export function parseServiceAccount(raw: string): Record<string, string> {
  let value = raw.trim();
  const quote = value[0];
  if ((quote === "'" || quote === '"') && value.endsWith(quote)) {
    value = value.slice(1, -1);
  }
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && parsed.private_key)
      return parsed;
  } catch {
    // reported below
  }
  throw new SheetAccessError(
    'GOOGLE_SERVICE_ACCOUNT is not a service-account JSON key',
  );
}

/** Reads sheets shared (Viewer is enough) with the GOOGLE_SERVICE_ACCOUNT robot. */
export class GoogleSheetReader implements SheetReader {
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
      scopes: [READ_ONLY_SCOPE],
    });
    return this.auth;
  }

  private async get<T>(url: string): Promise<T> {
    const auth = this.client();
    try {
      const res = await auth.request<T>({ url, timeout: REQUEST_TIMEOUT_MS });
      return res.data;
    } catch (err) {
      const status = (err as { response?: { status?: number } }).response
        ?.status;
      if (status === 403) {
        const email = auth.email;
        throw new SheetAccessError(
          `the sheet is not shared with ${email ?? 'the service account'} (share it as Viewer)`,
        );
      }
      if (status === 404) {
        throw new SheetAccessError('no Google Sheet exists at this link');
      }
      throw err;
    }
  }

  async readTabs(sheetId: string, tabTitles: string[]): Promise<SheetTabs> {
    const id = encodeURIComponent(sheetId);
    const meta = await this.get<SpreadsheetMeta>(
      `${SHEETS_API}/${id}?fields=sheets.properties.title`,
    );
    const wanted = new Set(tabTitles.map(normalizeTitle));
    const titles = (meta.sheets ?? [])
      .map((s) => s.properties?.title ?? '')
      .filter((t) => wanted.has(normalizeTitle(t)));
    if (!titles.length) return {};

    // Unformatted values: dates come back as serial numbers and times as day
    // fractions, whatever display format the editor picked.
    const params = new URLSearchParams({
      valueRenderOption: 'UNFORMATTED_VALUE',
      dateTimeRenderOption: 'SERIAL_NUMBER',
    });
    for (const t of titles)
      params.append('ranges', `'${t.replace(/'/g, "''")}'`);
    const data = await this.get<BatchGetResponse>(
      `${SHEETS_API}/${id}/values:batchGet?${params.toString()}`,
    );
    return Object.fromEntries(
      titles.map((t, i) => [t, data.valueRanges?.[i]?.values ?? []]),
    );
  }
}
