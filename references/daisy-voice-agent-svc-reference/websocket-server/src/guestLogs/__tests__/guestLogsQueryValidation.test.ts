/* global describe, expect, it */
import { buildDayBuckets, toTranscriptLine } from '../guestLogsService';
import {
  GuestLogsRequestError,
  isUuid,
  parseConversationChannel,
  parseDateRange,
  parsePage,
} from '../queryValidation';

const NOW = new Date('2026-11-23T10:00:00.000Z');

function expectInvalid(
  run: () => unknown,
  status = 400,
  code = 'invalid_request',
) {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(GuestLogsRequestError);
    expect((error as GuestLogsRequestError).status).toBe(status);
    expect((error as GuestLogsRequestError).code).toBe(code);
    return;
  }
  throw new Error('expected a GuestLogsRequestError');
}

describe('parseDateRange', () => {
  it('defaults to the last 7 days ending now', () => {
    expect(parseDateRange({}, NOW)).toEqual({
      from: new Date('2026-11-16T10:00:00.000Z'),
      to: NOW,
      fromDay: null,
      toDay: null,
    });
  });

  it('reads a date `to` as the whole day and keeps both days for daily volumes', () => {
    expect(
      parseDateRange({ from: '2026-11-01', to: '2026-11-30' }, NOW),
    ).toEqual({
      from: new Date('2026-11-01T00:00:00.000Z'),
      to: new Date('2026-12-01T00:00:00.000Z'),
      fromDay: '2026-11-01',
      toDay: '2026-11-30',
    });
  });

  it('defaults `from` to 7 whole days when only a date `to` is given', () => {
    expect(parseDateRange({ to: '2026-11-07' }, NOW)).toEqual(
      expect.objectContaining({
        from: new Date('2026-11-01T00:00:00.000Z'),
        fromDay: '2026-11-01',
        toDay: '2026-11-07',
      }),
    );
  });

  it('accepts date-times with offsets and reads a missing zone as UTC', () => {
    const range = parseDateRange(
      { from: '2026-11-01T00:00:00-06:00', to: '2026-11-02T12:30' },
      NOW,
    );
    expect(range.from.toISOString()).toBe('2026-11-01T06:00:00.000Z');
    expect(range.to.toISOString()).toBe('2026-11-02T12:30:00.000Z');
  });

  it('reads a space before the offset as the + of an unencoded query string', () => {
    const range = parseDateRange(
      { from: '2026-11-01T00:00:00 05:30', to: '2026-11-02T00:00:00+05:30' },
      NOW,
    );
    expect(range.from.toISOString()).toBe('2026-10-31T18:30:00.000Z');
    expect(range.to.toISOString()).toBe('2026-11-01T18:30:00.000Z');
  });

  it('allows exactly 31 days and refuses 32', () => {
    expect(() =>
      parseDateRange({ from: '2026-11-01', to: '2026-12-01' }, NOW),
    ).not.toThrow();
    expectInvalid(() =>
      parseDateRange({ from: '2026-11-01', to: '2026-12-02' }, NOW),
    );
  });

  it.each([
    [{ from: '2026-02-30' }],
    [{ from: 'yesterday' }],
    [{ to: '2026-11-01T25:00:00Z' }],
    [{ from: ['2026-11-01', '2026-11-02'] }],
    [{ from: '2026-11-10', to: '2026-11-10T00:00:00Z' }],
    [{ from: '2026-11-01T00:00:00  05:30' }],
    [{ from: '2026-11-01 00:00:00Z' }],
  ])('refuses %j', (query) => {
    expectInvalid(() => parseDateRange(query, NOW));
  });
});

describe('parseDateRange: dates Postgres and the day buckets can take', () => {
  it.each([
    // Postgres has no year 0, and JS writes years past 9999 in a form it can't read.
    [{ from: '0000-01-01', to: '0000-01-02' }],
    [{ from: '0000-06-01T00:00:00Z', to: '0000-06-02T00:00:00Z' }],
    [{ from: '9999-12-30', to: '9999-12-31' }],
    [{ to: '9999-12-31' }],
    [{ from: '9999-01-01T00:00:00Z', to: '9999-01-01T00:00:01Z' }],
    [{ from: '1969-12-31', to: '1970-01-01' }],
    // In range as written, out of it once resolved: the offset, then the default `from`.
    [{ from: '1970-01-01T00:00:00+05:00', to: '1970-01-02' }],
    [{ to: '1970-01-03' }],
  ])('refuses %j', (query) => {
    expectInvalid(() => parseDateRange(query, NOW));
  });

  it.each([
    [{ from: '1970-01-01', to: '1970-01-02' }],
    [{ from: '9998-12-30', to: '9998-12-31' }],
    [{ from: '9998-12-31T00:00:00Z', to: '9999-01-01T00:00:00Z' }],
  ])('accepts %j', (query) => {
    expect(() => parseDateRange(query, NOW)).not.toThrow();
  });
});

describe('parsePage', () => {
  it('defaults to page 1 of 50', () => {
    expect(parsePage({})).toEqual({ page: 1, limit: 50, offset: 0 });
  });

  it('computes the offset', () => {
    expect(parsePage({ page: '3', limit: '20' })).toEqual({
      page: 3,
      limit: 20,
      offset: 40,
    });
  });

  it.each([
    { page: '0' },
    { page: '1.5' },
    { limit: '0' },
    { limit: '101' },
    { limit: '-1' },
  ])('refuses %j', (query) => {
    expectInvalid(() => parsePage(query));
  });
});

describe('parseConversationChannel', () => {
  it('returns undefined without a channel, or the channel asked for', () => {
    expect(parseConversationChannel({})).toBeUndefined();
    expect(parseConversationChannel({ channel: 'email' })).toBe('email');
  });

  it.each([
    { channel: 'fax' },
    { channel: 'SMS' },
    { channel: ['sms', 'chat'] },
  ])('refuses %j', (query) => {
    expectInvalid(() => parseConversationChannel(query));
  });
});

describe('isUuid', () => {
  it.each([
    ['00000000-0000-4000-8000-000000000001', true],
    ['A0000000-0000-4000-8000-00000000000F', true],
    ['not-a-uuid', false],
    ["00000000-0000-4000-8000-000000000001' OR 1=1", false],
    ['', false],
  ])('%s -> %s', (value, expected) => {
    expect(isUuid(value)).toBe(expected);
  });
});

describe('buildDayBuckets', () => {
  const hotel = (timezone: string | null) => ({
    hotel_id: 'a0000000-0000-4000-8000-000000000001',
    hotel_name: 'A',
    timezone,
  });

  it('cuts days at local midnight across the DST change', () => {
    const buckets = buildDayBuckets(
      hotel('America/Chicago'),
      parseDateRange({ from: '2026-10-31', to: '2026-11-01' }, NOW),
    );
    expect(
      buckets.map((b) => [b.day, b.start.toISOString(), b.end.toISOString()]),
    ).toEqual([
      ['2026-10-31', '2026-10-31T05:00:00.000Z', '2026-11-01T05:00:00.000Z'],
      ['2026-11-01', '2026-11-01T05:00:00.000Z', '2026-11-02T06:00:00.000Z'],
    ]);
  });

  it('covers every local day a 31-day date-time range touches', () => {
    const buckets = buildDayBuckets(
      hotel('America/Chicago'),
      parseDateRange(
        { from: '2026-10-01T00:00:00Z', to: '2026-11-01T00:00:00Z' },
        NOW,
      ),
    );
    expect(buckets).toHaveLength(32);
    expect(buckets[0].day).toBe('2026-09-30');
    expect(buckets[31].day).toBe('2026-10-31');
  });

  it('gives the DST day 25 hours and keeps the days back to back', () => {
    const buckets = buildDayBuckets(
      hotel('America/Chicago'),
      parseDateRange({ from: '2026-10-05', to: '2026-11-04' }, NOW),
    );
    expect(buckets).toHaveLength(31);
    const hours = buckets.map(
      (b) => (b.end.getTime() - b.start.getTime()) / 3_600_000,
    );
    expect(hours.filter((h) => h === 25)).toHaveLength(1);
    expect(hours.filter((h) => h !== 24 && h !== 25)).toEqual([]);
    for (let i = 1; i < buckets.length; i++) {
      expect(buckets[i].start).toEqual(buckets[i - 1].end);
    }
  });

  it('uses the local days a date-time range touches, New York when the hotel has no timezone', () => {
    const buckets = buildDayBuckets(
      hotel(null),
      parseDateRange(
        { from: '2026-11-20T03:00:00Z', to: '2026-11-21T05:00:00Z' },
        NOW,
      ),
    );
    expect(buckets.map((b) => b.day)).toEqual(['2026-11-19', '2026-11-20']);
  });
});

describe('buildDayBuckets with a hotel timezone that is not one', () => {
  it.each(['America/Chicgo', 'Central Time', ' '])(
    'throws for %j rather than cutting the days in New York',
    (timezone) => {
      expect(() =>
        buildDayBuckets(
          {
            hotel_id: 'a0000000-0000-4000-8000-000000000001',
            hotel_name: 'A',
            timezone,
          },
          parseDateRange({ from: '2026-11-01', to: '2026-11-02' }, NOW),
        ),
      ).toThrow(
        `Hotel a0000000-0000-4000-8000-000000000001 has an invalid timezone: ${JSON.stringify(timezone)}`,
      );
    },
  );
});

describe('buildDayBuckets at the edges of the accepted dates', () => {
  const hotel = (timezone: string) => ({
    hotel_id: 'a0000000-0000-4000-8000-000000000001',
    hotel_name: 'A',
    timezone,
  });

  it.each(['America/Chicago', 'Asia/Kolkata', 'Pacific/Kiritimati'])(
    'gives instants Postgres can read for the first and last accepted days (%s)',
    (timezone) => {
      for (const query of [
        { from: '1970-01-01', to: '1970-01-02' },
        { from: '9998-12-30', to: '9998-12-31' },
        { from: '9998-12-31T00:00:00Z', to: '9999-01-01T00:00:00Z' },
      ]) {
        const buckets = buildDayBuckets(
          hotel(timezone),
          parseDateRange(query, NOW),
        );
        expect(buckets.length).toBeGreaterThanOrEqual(2);
        for (const bucket of buckets) {
          expect(bucket.start.toISOString()).toMatch(/^(19|99)\d{2}-/);
          expect(bucket.end.toISOString()).toMatch(/^(19|99)\d{2}-/);
          expect(bucket.end.getTime()).toBeGreaterThan(bucket.start.getTime());
        }
      }
    },
  );

  it('stops at the last day even when the day after has a five-digit year', () => {
    // Compared as text, '10000-01-01' sorts before '9999-12-31' and the loop never ended.
    const buckets = buildDayBuckets(hotel('America/Chicago'), {
      from: new Date('9999-12-30T00:00:00.000Z'),
      to: new Date(Date.UTC(9999, 11, 31) + 24 * 60 * 60 * 1000),
      fromDay: '9999-12-30',
      toDay: '9999-12-31',
    });
    expect(buckets.map((b) => b.day)).toEqual(['9999-12-30', '9999-12-31']);
  });
});

describe('toTranscriptLine', () => {
  const at = new Date('2026-11-20T10:00:00Z');

  it.each([
    ['USER', 'Hello', { role: 'guest', text: 'Hello' }],
    ['AI', ' Hi there ', { role: 'agent', text: 'Hi there' }],
    [
      'AI',
      'Response from Manager: On my way.',
      { role: 'staff', text: 'On my way.' },
    ],
    [
      'AI',
      'Response from the manager at The Marlo: Your room is ready: 204.',
      { role: 'staff', text: 'Your room is ready: 204.' },
    ],
    [
      'AI',
      'response from the MANAGER: Parking is free.',
      { role: 'staff', text: 'Parking is free.' },
    ],
    [
      'AI',
      'Response from the manager at the front desk is pending',
      {
        role: 'agent',
        text: 'Response from the manager at the front desk is pending',
      },
    ],
    [
      'AI',
      'A response from the manager: soon',
      { role: 'agent', text: 'A response from the manager: soon' },
    ],
  ])('maps %s "%s"', (role, message, expected) => {
    expect(toTranscriptLine({ role, message, timestamp: at })).toEqual({
      ...expected,
      at: '2026-11-20T10:00:00.000Z',
    });
  });

  it.each([
    ['SYSTEM', 'You are the hotel assistant.'],
    ['TOOL_CALLS', null],
    ['TOOL_CALL_RESULT', '{"ok":true}'],
    ['AI', '   '],
    ['AI', 'Response from Manager:'],
    ['AI', 'Response from the manager at The Marlo:  '],
  ])('drops %s rows like %j', (role, message) => {
    expect(toTranscriptLine({ role, message, timestamp: at })).toBeNull();
  });
});
