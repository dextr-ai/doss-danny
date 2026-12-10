import {
  SlackTelegramMirror,
  splitForTelegram,
  toPlainText,
} from '@/services/notification/slackTelegramMirror';

const CONTENT = {
  message: 'New Escalation Received: <b>late check-in</b>',
  parseMode: 'HTML' as const,
  actions: [[{ text: 'Take control', data: 'barge:1' }]],
  replyToMessageId: '1731170000.000100',
};

function harness(channels: Record<string, string>) {
  const telegram = { sendMessage: jest.fn().mockResolvedValue(42) };
  const createTelegram = jest.fn(() => telegram);
  const mirror = new SlackTelegramMirror(channels, createTelegram);
  return { mirror, telegram, createTelegram };
}

describe('SlackTelegramMirror', () => {
  it('copies the message as plain text to the mapped Telegram chat', async () => {
    const { mirror, telegram } = harness({ C0ALERTS: '-1004274675291' });

    await mirror.mirror('C0ALERTS', CONTENT);

    expect(telegram.sendMessage).toHaveBeenCalledWith({
      recipient: '-1004274675291',
      content: { message: 'New Escalation Received: late check-in' },
    });
  });

  it('does nothing for a channel without a mapping', async () => {
    const { mirror, telegram, createTelegram } = harness({
      C0ALERTS: '-1004274675291',
    });

    await mirror.mirror('C0FYI', CONTENT);

    expect(telegram.sendMessage).not.toHaveBeenCalled();
    expect(createTelegram).not.toHaveBeenCalled();
  });

  it('does nothing when no mirror is configured', async () => {
    const { mirror, createTelegram } = harness({});

    await mirror.mirror('C0ALERTS', CONTENT);

    expect(createTelegram).not.toHaveBeenCalled();
  });

  it('never throws when Telegram fails', async () => {
    const { mirror, telegram } = harness({ C0ALERTS: '-1004274675291' });
    telegram.sendMessage.mockRejectedValue(new Error('chat not found'));

    await expect(mirror.mirror('C0ALERTS', CONTENT)).resolves.toBeUndefined();
  });

  it('never throws when the Telegram client cannot be created', async () => {
    const mirror = new SlackTelegramMirror({ C0ALERTS: '-1' }, () => {
      throw new Error('TELEGRAM_BOT_TOKEN missing');
    });

    await expect(mirror.mirror('C0ALERTS', CONTENT)).resolves.toBeUndefined();
  });

  it('sends a long message in Telegram-sized parts', async () => {
    const { mirror, telegram } = harness({ C0FYI: '-2' });
    const line = 'x'.repeat(3000);

    await mirror.mirror('C0FYI', { message: `${line}\n${line}\n${line}` });

    expect(telegram.sendMessage).toHaveBeenCalledTimes(3);
    for (const [payload] of telegram.sendMessage.mock.calls) {
      expect(payload.content.message.length).toBeLessThanOrEqual(4096);
    }
  });
});

describe('splitForTelegram', () => {
  it('keeps short text whole', () => {
    expect(splitForTelegram('hello')).toEqual(['hello']);
  });

  it('splits on line breaks when it can', () => {
    expect(splitForTelegram('aaaa\nbbbb\ncc', 9)).toEqual(['aaaa\nbbbb', 'cc']);
  });

  it('cuts a single long line at the limit', () => {
    expect(splitForTelegram('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
  });
});

describe('toPlainText', () => {
  it('turns Telegram HTML into readable text, keeping link URLs', () => {
    expect(
      toPlainText(
        '<b>Guest</b>: Tom &amp; Ann &lt;3<br>see <a href="https://x.dextr.ai/r?id=1">recording</a>',
        'HTML',
      ),
    ).toBe('Guest: Tom & Ann <3\nsee recording (https://x.dextr.ai/r?id=1)');
  });

  it('keeps unescaped guest text as it is', () => {
    expect(toPlainText('Name: a < b', 'HTML')).toBe('Name: a < b');
  });

  it('removes MarkdownV2 escapes and keeps link URLs', () => {
    expect(
      toPlainText('*Booking* BK1\\.  [link](https://x.dextr.ai)', 'MarkdownV2'),
    ).toBe('*Booking* BK1.  link (https://x.dextr.ai)');
  });

  it('leaves text without a parse mode unchanged', () => {
    expect(toPlainText('plain <b>text</b>')).toBe('plain <b>text</b>');
  });
});
