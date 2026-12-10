jest.mock('@/utils/kpiLogger', () => ({
  ...jest.requireActual('@/utils/kpiLogger'),
  logKpi: jest.fn(),
}));

import { SlackError } from '@/errors/SlackError';
import { ChatOutboundMessageRepository } from '@/repositories/ChatOutboundMessageRepository';
import { SlackNotificationService } from '@/services/notification/slackNotificationService';
import { SlackApiResponse } from '@/services/slack/slackApiClient';
import { StubSlackApiClient } from '@/test/stubs/StubSlackApiClient';
import { StubSlackTokenResolver } from '@/test/stubs/StubSlackTokenResolver';
import { KpiStat, logKpi } from '@/utils/kpiLogger';

const CHANNEL = 'C0CHECKIN';
const HOTEL_PHONE = '+15551234567';

function createHarness() {
  const api = new StubSlackApiClient();
  const resolver = new StubSlackTokenResolver().addChannel(CHANNEL, {
    assistant_phone_number: HOTEL_PHONE,
  });
  const outboundMessages = {
    record: jest.fn().mockResolvedValue(undefined),
  } as unknown as ChatOutboundMessageRepository;
  const hotels = {
    findByTelegramCheckInGroupId: jest
      .fn()
      .mockResolvedValue({ assistant_phone_number: HOTEL_PHONE }),
    findByTelegramTranscriptGroupId: jest.fn().mockResolvedValue(null),
    findByTelegramAlertsChannelId: jest.fn().mockResolvedValue(null),
  };
  const sleep = jest.fn().mockResolvedValue(undefined);
  const mirror = { mirror: jest.fn().mockResolvedValue(undefined) };
  const service = new SlackNotificationService({
    api,
    resolver,
    outboundMessages,
    hotels,
    sleep,
    mirror,
  });
  return { service, api, resolver, outboundMessages, hotels, sleep, mirror };
}

function send(
  service: SlackNotificationService,
  content: Parameters<SlackNotificationService['sendMessage']>[0]['content'],
  recipient = CHANNEL,
) {
  return service.sendMessage({
    recipient,
    content,
  });
}

beforeEach(() => {
  (logKpi as jest.Mock).mockReset();
});

describe('SlackNotificationService.sendMessage', () => {
  it('hands every sent message to the mirror with its channel', async () => {
    const { service, mirror } = createHarness();
    const content = { message: 'Booking created', parseMode: 'HTML' as const };

    await send(service, content);

    expect(mirror.mirror).toHaveBeenCalledWith(CHANNEL, content);
  });

  it('does not mirror a message Slack refused', async () => {
    const { service, api, mirror } = createHarness();
    api.failNextWith = ['channel_not_found'];

    await expect(send(service, { message: 'x' })).rejects.toThrow();
    expect(mirror.mirror).not.toHaveBeenCalled();
  });

  it('posts with the workspace bot token and returns the message ts', async () => {
    const { service, api, outboundMessages } = createHarness();

    const ts = await send(service, { message: '<b>Hi</b>', parseMode: 'HTML' });

    expect(api.messages).toHaveLength(1);
    expect(api.messages[0]).toMatchObject({
      ts,
      channel: CHANNEL,
      text: '*Hi*',
      token: 'xoxb-test',
    });
    expect(api.calls[0].body).toMatchObject({
      unfurl_links: false,
      unfurl_media: false,
    });
    expect(outboundMessages.record).toHaveBeenCalledWith({
      provider: 'slack',
      channel_id: CHANNEL,
      message_id: ts,
      text: '<b>Hi</b>',
    });
    expect(logKpi).toHaveBeenCalledWith(
      expect.objectContaining({
        stat: KpiStat.SlackMessageSent,
        clientId: HOTEL_PHONE,
      }),
    );
  });

  it('posts a reply into the thread of the message it answers', async () => {
    const { service, api } = createHarness();
    const root = await send(service, { message: 'root' });

    await send(service, { message: 'reply', replyToMessageId: root });

    expect(api.messages[1].threadTs).toBe(root);
  });

  it('sends buttons as blocks that carry the action data', async () => {
    const { service, api } = createHarness();

    const ts = await send(service, {
      message: 'Send this?',
      actions: [[{ text: 'Send', data: 'mgr_send' }]],
    });

    const message = api.find(CHANNEL, ts)!;
    expect(api.textOf(message)).toBe('Send this?');
    expect(api.buttonsOf(message)).toEqual([
      { title: 'Send', data: 'mgr_send' },
    ]);
  });

  it('keeps going when storing the outbound message fails', async () => {
    const { service, outboundMessages } = createHarness();
    (outboundMessages.record as jest.Mock).mockRejectedValue(
      new Error('db down'),
    );

    await expect(send(service, { message: 'hi' })).resolves.toEqual(
      expect.any(String),
    );
  });

  it('retries a 429 after the Retry-After delay', async () => {
    const { service, api, sleep } = createHarness();
    const original = api.call.bind(api);
    let throttled = 2;
    api.call = async (method, token, body): Promise<SlackApiResponse> => {
      if (throttled-- > 0) {
        throw { status: 429, response: { headers: { 'retry-after': '3' } } };
      }
      return original(method, token, body);
    };

    await send(service, { message: 'hi' });

    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(3000);
    expect(api.messages).toHaveLength(1);
  });

  it('gives up after three throttled attempts', async () => {
    const { service, api } = createHarness();
    api.call = async () => {
      throw { status: 429, message: 'ratelimited' };
    };

    await expect(send(service, { message: 'hi' })).rejects.toBeInstanceOf(
      SlackError,
    );
    expect(logKpi).toHaveBeenCalledWith(
      expect.objectContaining({ stat: KpiStat.SlackMessageSendFailed }),
    );
  });

  it.each([
    ['not_in_channel', /not in Slack channel/],
    ['channel_not_found', /was not found/],
    ['is_archived', /archived/],
    ['ratelimited_other', /ratelimited_other/],
  ])('maps the Slack error %s to a SlackError', async (code, pattern) => {
    const { service, api, resolver } = createHarness();
    api.failNextWith = [code];

    await expect(send(service, { message: 'hi' })).rejects.toThrow(pattern);
    expect(resolver.disabledChannels).toEqual([]);
  });

  it('marks the install disabled when Slack rejects the token', async () => {
    const { service, api, resolver } = createHarness();
    api.failNextWith = ['token_revoked'];

    await expect(send(service, { message: 'hi' })).rejects.toThrow(
      /rejected the bot token/,
    );

    expect(resolver.disabledChannels).toEqual([CHANNEL]);
    await expect(send(service, { message: 'again' })).rejects.toThrow(
      SlackError,
    );
    expect(api.calls).toHaveLength(1);
  });

  it('fails without calling Slack when the channel has no install', async () => {
    const { service, api } = createHarness();

    await expect(send(service, { message: 'hi' }, 'CUNKNOWN')).rejects.toThrow(
      SlackError,
    );
    expect(api.calls).toHaveLength(0);
  });
});

describe('SlackNotificationService.editMessage', () => {
  it('edits the text and removes the buttons when none are given', async () => {
    const { service, api } = createHarness();
    const ts = await send(service, {
      message: 'Confirm?',
      actions: [[{ text: 'Send', data: 'mgr_send' }]],
    });

    await service.editMessage(CHANNEL, ts, { message: 'Sent' });

    const message = api.find(CHANNEL, ts)!;
    expect(message.text).toBe('Sent');
    expect(api.buttonsOf(message)).toEqual([]);
    expect(message.edits).toBe(1);
  });

  it('reports a message that no longer exists', async () => {
    const { service } = createHarness();

    await expect(
      service.editMessage(CHANNEL, '1700000000.999999', { message: 'x' }),
    ).rejects.toThrow(/message_not_found/);
  });
});

describe('SlackNotificationService.deleteMessage', () => {
  it('deletes the message', async () => {
    const { service, api } = createHarness();
    const ts = await send(service, { message: 'hi' });

    await service.deleteMessage(CHANNEL, ts);

    expect(api.messages).toHaveLength(0);
  });
});
