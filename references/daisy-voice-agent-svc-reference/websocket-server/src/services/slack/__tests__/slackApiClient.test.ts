import { redactSlackBody } from '@/services/slack/slackApiClient';

describe('redactSlackBody', () => {
  it('hides the message content of a request and keeps the routing fields', () => {
    expect(
      redactSlackBody({
        channel: 'C0CHECKIN',
        thread_ts: '1700000000.000100',
        text: 'Guest Phone: +14155550100',
        blocks: [{ type: 'section', text: { text: '+14155550100' } }],
      }),
    ).toEqual({
      channel: 'C0CHECKIN',
      thread_ts: '1700000000.000100',
      text: '[REDACTED]',
      blocks: '[REDACTED]',
    });
  });

  it('hides the message Slack echoes back in a response', () => {
    expect(
      redactSlackBody({
        ok: true,
        channel: 'C0CHECKIN',
        ts: '1700000000.000100',
        message: { text: 'Guest Phone: +14155550100' },
      }),
    ).toEqual({
      ok: true,
      channel: 'C0CHECKIN',
      ts: '1700000000.000100',
      message: '[REDACTED]',
    });
  });

  it('passes through bodies that are not objects', () => {
    expect(redactSlackBody(undefined)).toBeUndefined();
    expect(redactSlackBody('plain')).toBe('plain');
    expect(redactSlackBody([1])).toEqual([1]);
  });
});
