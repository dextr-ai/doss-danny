import { DateCheckService, SHEET_CACHE_MS } from '../dateCheckService';
import { SheetAccessError, SheetReader } from '../googleSheetReader';
import { SheetTabs } from '../sheetCalendar';
import { hendersonSheet } from './hendersonSheet';

const SHEET_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const SHEET_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit?gid=0`;

/** An in-memory sheet that can be edited between calls, like a person editing the real one. */
class StubSheetReader implements SheetReader {
  reads = 0;
  constructor(public tabs: SheetTabs | Error) {}
  async readTabs(sheetId: string): Promise<SheetTabs> {
    this.reads++;
    if (sheetId !== SHEET_ID)
      throw new SheetAccessError('no Google Sheet exists at this link');
    if (this.tabs instanceof Error) throw this.tabs;
    return structuredClone(this.tabs);
  }
}

describe('DateCheckService', () => {
  let now: Date;
  const clock = () => now;

  beforeEach(() => {
    // Monday, November 9th 2026, 10 AM in New York.
    now = new Date('2026-11-09T15:00:00Z');
  });

  it('answers from the sheet and picks up edits once the 30-second cache expires', async () => {
    const reader = new StubSheetReader(hendersonSheet());
    const service = new DateCheckService(reader, clock);
    const input = { sheet_url: SHEET_URL, date: '2026-11-13', time: '18:00' };

    expect((await service.check(input)).status).toBe('OPEN');

    (reader.tabs as SheetTabs).Blocked.push([
      '2026-11-13',
      '',
      '',
      '',
      'we have a private party',
      '',
    ]);
    expect((await service.check(input)).status).toBe('OPEN');
    expect(reader.reads).toBe(1);

    now = new Date(now.getTime() + SHEET_CACHE_MS);
    expect(await service.check(input)).toMatchObject({
      status: 'BLOCKED',
      reason: 'we have a private party',
    });
    expect(reader.reads).toBe(2);
  });

  it('skips the cache when asked for a fresh read, and after forget', async () => {
    const reader = new StubSheetReader(hendersonSheet());
    const service = new DateCheckService(reader, clock);
    const input = { sheet_url: SHEET_URL, date: '2026-11-13' };

    await service.check(input);
    await service.check({ ...input, fresh: true });
    expect(reader.reads).toBe(2);

    service.forget(SHEET_ID);
    await service.check(input);
    expect(reader.reads).toBe(3);
  });

  it('says CHECK_UNAVAILABLE with what to fix, never a guess, when the sheet is unreadable or broken', async () => {
    const notShared = new DateCheckService(
      new StubSheetReader(
        new SheetAccessError(
          'the sheet is not shared with dextr-bot@example.iam.gserviceaccount.com (share it as Viewer)',
        ),
      ),
      clock,
    );
    expect(
      await notShared.check({ sheet_url: SHEET_URL, date: '2026-11-13' }),
    ).toEqual({
      status: 'CHECK_UNAVAILABLE',
      problems: [
        'the sheet is not shared with dextr-bot@example.iam.gserviceaccount.com (share it as Viewer)',
      ],
      instruction: expect.stringContaining('Do NOT guess'),
    });

    const broken = hendersonSheet();
    broken.Blocked.push(['next friday', '', '', '', 'party', '']);
    const brokenService = new DateCheckService(
      new StubSheetReader(broken),
      clock,
    );
    expect(
      await brokenService.check({ sheet_url: SHEET_URL, date: '2026-11-13' }),
    ).toMatchObject({
      status: 'CHECK_UNAVAILABLE',
      problems: ['Blocked row 3: from_date "next friday" is not a date'],
    });
  });

  it('retries a failed read on the next call instead of caching the failure', async () => {
    const reader = new StubSheetReader(new Error('socket hang up'));
    const service = new DateCheckService(reader, clock);
    const input = { sheet_url: SHEET_URL, date: '2026-11-13' };

    expect((await service.check(input)).status).toBe('CHECK_UNAVAILABLE');
    reader.tabs = hendersonSheet();
    expect((await service.check(input)).status).toBe('OPEN');
    expect(reader.reads).toBe(2);
  });
});
