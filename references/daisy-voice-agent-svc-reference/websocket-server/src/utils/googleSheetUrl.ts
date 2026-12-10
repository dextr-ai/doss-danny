/** A Google Sheets link: https://docs.google.com/spreadsheets/d/<id>/... */
export const GOOGLE_SHEET_URL =
  /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,128})(?:[/?#].*)?$/;

/** The spreadsheet id inside a Google Sheets link, or null when it isn't one. */
export function sheetIdFromUrl(url: string): string | null {
  return GOOGLE_SHEET_URL.exec(url.trim())?.[1] ?? null;
}
