import { hendersonSheet } from '../../dateCheck/__tests__/hendersonSheet';
import {
  SheetAccessError,
  SheetReader,
} from '../../dateCheck/googleSheetReader';
import { SheetTabs } from '../../dateCheck/sheetCalendar';
import { AvailabilitySheetService } from '../availabilitySheetService';
import {
  normalizeTabTitle,
  SheetEditor,
  TabRender,
  TextRows,
} from '../googleSheetEditor';

const SHEET_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';

/** One in-memory sheet behind both the text editor and the date-check reader, like the real one. */
class StubSheet implements SheetEditor, SheetReader {
  writes: { title: string; rows: TextRows; previous: TextRows }[] = [];
  failWrites: Error | null = null;
  /** How Google stores typed text (locale conversion); stored as sent by default. */
  storeAs: (rows: TextRows) => TextRows = (rows) => rows;
  /** Cells that hold a formula: shown as `tabs`, read as this with render 'restorable'. */
  formulas: Record<string, Record<string, string>> = {};
  /** Called before each text/restorable read with its 0-based number. */
  onRead: (n: number) => void = () => {};
  private reads = 0;
  constructor(public tabs: SheetTabs) {}

  async readTabs(): Promise<SheetTabs> {
    return structuredClone(this.tabs);
  }

  async readTabsText(
    _sheetId: string,
    titles: string[],
    render: TabRender = 'text',
  ): Promise<Record<string, TextRows>> {
    this.onRead(this.reads++);
    await Promise.resolve();
    const wanted = new Set(titles.map(normalizeTabTitle));
    return Object.fromEntries(
      Object.entries(this.tabs)
        .filter(([t]) => wanted.has(normalizeTabTitle(t)))
        .map(([t, rows]) => [
          t,
          rows.map((r, i) =>
            r.map(
              (c, j) =>
                (render === 'restorable' && this.formulas[t]?.[`${i},${j}`]) ||
                (c == null ? '' : String(c)),
            ),
          ),
        ]),
    );
  }

  async replaceTab(
    _sheetId: string,
    title: string,
    rows: TextRows,
    previous: TextRows,
  ): Promise<void> {
    if (this.failWrites) throw this.failWrites;
    await Promise.resolve();
    this.writes.push({ title, rows, previous });
    this.tabs[title] = this.storeAs(rows);
  }
}

const BLOCKED_HEADER = [
  'from_date',
  'to_date',
  'from_time',
  'to_time',
  'reason',
  'notes',
];

describe('AvailabilitySheetService', () => {
  let sheet: StubSheet;
  const forget = jest.fn();
  let service: AvailabilitySheetService;

  beforeEach(() => {
    sheet = new StubSheet(hendersonSheet());
    forget.mockReset();
    service = new AvailabilitySheetService(sheet, sheet, { forget });
  });

  it('reads every calendar tab as text, keyed by the standard tab names', async () => {
    const tabs = await service.read(SHEET_ID);
    expect(Object.keys(tabs)).toEqual([
      'Settings',
      'Hours',
      'Blocked',
      'Special Hours',
    ]);
    expect(tabs.Blocked[0]).toEqual(BLOCKED_HEADER);
  });

  it('writes a whole tab, returns the old rows for an undo, and drops the cached copy', async () => {
    const before = (await service.read(SHEET_ID)).Blocked;
    const rows = [
      ...before,
      ['2026-12-24', '2026-12-24', '', '', 'Closed for Christmas Eve', ''],
    ];

    const result = await service.write(SHEET_ID, 'blocked', rows);

    expect(result).toMatchObject({
      ok: true,
      tab: 'Blocked',
      rows_written: rows.length - 1,
      previous_rows: before,
    });
    expect(sheet.writes).toEqual([
      { title: 'Blocked', rows, previous: before },
    ]);
    expect(forget).toHaveBeenCalledWith(SHEET_ID);
  });

  it('refuses rows the date check could not read and saves nothing', async () => {
    const result = await service.write(SHEET_ID, 'Blocked', [
      BLOCKED_HEADER,
      ['not a date', '', '', '', 'party', ''],
    ]);

    expect(result).toMatchObject({ ok: false, status: 422 });
    expect(sheet.writes).toEqual([]);
    expect(forget).not.toHaveBeenCalled();
  });

  it('puts the old rows back when Google stores the rows as something the date check cannot read', async () => {
    const before = (await service.read(SHEET_ID)).Blocked;
    const rows = [
      ...before,
      ['2026-12-24', '2026-12-24', '', '', 'Closed', ''],
    ];
    sheet.storeAs = (r) =>
      r.map((row) => row.map((c) => (c === '2026-12-24' ? '24.12.2026x' : c)));

    const result = await service.write(SHEET_ID, 'Blocked', rows);

    expect(result).toMatchObject({ ok: false, status: 422 });
    expect(sheet.writes.map((w) => w.rows)).toEqual([rows, before]);
    expect((await service.read(SHEET_ID)).Blocked).toEqual(before);
  });

  it('refuses a tab that is not a calendar tab', async () => {
    const result = await service.write(SHEET_ID, 'Bookings', [['a']]);
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(sheet.writes).toEqual([]);
  });

  it('reports a Google failure without claiming it saved', async () => {
    sheet.failWrites = new SheetAccessError(
      'the sheet is not shared with dextr-bot@example.iam.gserviceaccount.com as Editor',
    );
    const rows = (await service.read(SHEET_ID)).Blocked;

    const result = await service.write(SHEET_ID, 'Blocked', rows);

    expect(result).toMatchObject({
      ok: false,
      status: 502,
      problems: [
        'the sheet is not shared with dextr-bot@example.iam.gserviceaccount.com as Editor',
      ],
    });
    expect(forget).not.toHaveBeenCalled();
  });

  it('says the rows were saved, with the old rows, when reading them back fails', async () => {
    const before = (await service.read(SHEET_ID)).Blocked;
    sheet.onRead = (n) => {
      // 0: read() above; 1, 2: before the write; 3: the read-back.
      if (n === 3) throw new Error('socket hang up');
    };

    const result = await service.write(SHEET_ID, 'Blocked', before);

    expect(result).toMatchObject({
      ok: false,
      status: 502,
      previous_rows: before,
    });
    expect(result.message).toContain('were saved');
    expect(sheet.writes).toHaveLength(1);
  });

  it('does not undo a write when the tab changed again before the undo', async () => {
    const rows = [
      ...hendersonSheet().Blocked.map((r) => r.map(String)),
      ['2026-12-24', '', '', '', 'Closed', ''],
    ];
    sheet.storeAs = (r) =>
      r.map((row) => row.map((c) => (c === '2026-12-24' ? '24.12.2026x' : c)));
    const otherEdit = [BLOCKED_HEADER];
    sheet.onRead = (n) => {
      // 0, 1: before the write; 2: the read-back; 3: just before the undo.
      if (n === 3) sheet.tabs.Blocked = otherEdit;
    };

    const result = await service.write(SHEET_ID, 'Blocked', rows);

    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(result.message).toContain('nothing was undone');
    expect(sheet.writes).toHaveLength(1);
    expect(sheet.tabs.Blocked).toBe(otherEdit);
  });

  it('runs two writes to the same sheet one after the other', async () => {
    const rows = [
      ...hendersonSheet().Blocked.map((r) => r.map(String)),
      ['2026-12-24', '', '', '', 'Closed', ''],
    ];
    const second = [BLOCKED_HEADER];

    const [, later] = await Promise.all([
      service.write(SHEET_ID, 'Blocked', rows),
      service.write(SHEET_ID, 'Blocked', second),
    ]);

    expect(later).toMatchObject({ ok: true, previous_rows: rows });
    expect(sheet.tabs.Blocked).toEqual(second);
  });

  it('says a write Google did not confirm may have been saved, with the old rows', async () => {
    const before = (await service.read(SHEET_ID)).Blocked;
    sheet.failWrites = new Error('timeout of 8000ms exceeded');

    const result = await service.write(SHEET_ID, 'Blocked', before);

    expect(result).toMatchObject({
      ok: false,
      status: 502,
      previous_rows: before,
    });
    expect(result.message).toContain('may or may not');
    expect(forget).toHaveBeenCalledWith(SHEET_ID);
  });

  it('keeps formulas in the rows it returns and puts back on an undo', async () => {
    sheet.formulas.Blocked = { '1,1': '=A2' };
    const before = (await service.read(SHEET_ID)).Blocked;
    sheet.storeAs = (r) =>
      r.map((row) => row.map((c) => (c === '2026-12-24' ? '24.12.2026x' : c)));

    const result = await service.write(SHEET_ID, 'Blocked', [
      ...before,
      ['2026-12-24', '', '', '', 'Closed', ''],
    ]);

    expect(result).toMatchObject({ ok: false, status: 422 });
    expect(sheet.writes[1].rows[1][1]).toBe('=A2');
  });

  it('accepts formula rows (an undo of previous_rows) and checks what Google works out', async () => {
    const evaluate = (r: TextRows) =>
      r.map((row) =>
        row.map((c) => (c === '=DATE(2026,12,24)' ? '2026-12-24' : c)),
      );
    sheet.storeAs = evaluate;
    const rows = [
      ...hendersonSheet().Blocked.map((r) => r.map(String)),
      ['=DATE(2026,12,24)', '', '', '', 'Closed', ''],
    ];

    const result = await service.write(SHEET_ID, 'Blocked', rows);

    expect(result).toMatchObject({ ok: true });
    expect(sheet.tabs.Blocked.at(-1)?.[0]).toBe('2026-12-24');
  });
});
