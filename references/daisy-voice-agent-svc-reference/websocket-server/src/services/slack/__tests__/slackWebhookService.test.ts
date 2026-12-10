jest.mock('@/utils/kpiLogger', () => ({
  ...jest.requireActual('@/utils/kpiLogger'),
  logKpi: jest.fn(),
}));

import { Hotel } from '@/models/Hotel';
import { ChatOutboundMessageRepository } from '@/repositories/ChatOutboundMessageRepository';
import { ChatInteractionService } from '@/services/chat/chatInteractionService';
import {
  SlackEventEnvelope,
  SlackInteractionPayload,
  SlackWebhookService,
} from '@/services/slack/slackWebhookService';
import { StubSlackApiClient } from '@/test/stubs/StubSlackApiClient';
import { StubSlackTokenResolver } from '@/test/stubs/StubSlackTokenResolver';
import { KpiStat, logKpi } from '@/utils/kpiLogger';
import logger from '@/utils/logger';

const CHECK_IN = 'C0CHECKIN';
const TRANSCRIPT = 'C0TRANSCRIPT';
const TEAM = 'T1';
const HOTEL_PHONE = '+15551234567';
const ESCALATION_TEXT =
  '<b>Escalation</b>\n<b>📞 Guest Phone:</b> +14155550100\nNeeds a towel';
const TRANSCRIPT_TEXT =
  '<b>New Conversation Transcript</b>\n<b>📞 Guest Phone:</b> +14155550100';
const CONFIRMATION_TEXT =
  'Confirm your message:\n\nGuest: +14155550100\n────────MESSAGE────────\nSee you at 3\n────────MESSAGE────────';

const HOTEL = {
  id: 'hotel-1',
  assistant_phone_number: HOTEL_PHONE,
  telegram_check_in_group_id: CHECK_IN,
  telegram_transcript_group_id: TRANSCRIPT,
} as Hotel;

function createHarness() {
  const resolver = new StubSlackTokenResolver(TEAM)
    .addChannel(CHECK_IN, HOTEL)
    .addChannel(TRANSCRIPT, HOTEL);
  const api = new StubSlackApiClient();
  const hotelRepository = { findById: jest.fn().mockResolvedValue(HOTEL) };
  const chat = {
    buildEmailEscalationReplyCard: jest.fn().mockResolvedValue(null),
    handleEmailEscalationAction: jest
      .fn()
      .mockResolvedValue({ text: '✅ Sent:\n\nSee you at 3' }),
    handleEscalationReply: jest.fn().mockResolvedValue(undefined),
    handleEscalationReaction: jest.fn().mockResolvedValue(undefined),
    isManagerBargeInEnabled: jest.fn().mockResolvedValue(true),
    buildManagerReplyConfirmation: jest.fn().mockResolvedValue({
      message: CONFIRMATION_TEXT,
      actions: [[{ text: 'Send', data: 'mgr_send' }]],
    }),
    sendManagerReply: jest.fn().mockResolvedValue(undefined),
    buildManagerReplySentUi: jest
      .fn()
      .mockResolvedValue({ text: '✅ Sent', actions: undefined }),
    handleHandback: jest.fn().mockResolvedValue(undefined),
    handleResumeAi: jest.fn().mockResolvedValue(true),
    resumeAiUi: jest.fn().mockReturnValue({ text: 'AI is back' }),
  };
  const outbound = {
    find: jest.fn().mockImplementation(async (_p, _c, messageId: string) => {
      if (messageId === 'ESC') {
        return { text: ESCALATION_TEXT };
      }
      if (messageId === 'TR') {
        return { text: TRANSCRIPT_TEXT };
      }
      if (messageId === 'CONFIRM') {
        return { text: CONFIRMATION_TEXT };
      }
      return null;
    }),
  };
  const slack = {
    sendMessage: jest.fn().mockResolvedValue('1700000000.000900'),
    editMessage: jest.fn().mockResolvedValue(undefined),
  };
  const disableWorkspace = jest.fn().mockResolvedValue(['hotel-1']);

  const service = new SlackWebhookService(
    hotelRepository,
    chat as unknown as ChatInteractionService,
    outbound as unknown as ChatOutboundMessageRepository,
    resolver,
    api,
    () => slack,
    disableWorkspace,
  );
  return { service, resolver, api, chat, outbound, slack, disableWorkspace };
}

function eventOf(
  event: SlackEventEnvelope['event'],
  teamId: string | undefined = TEAM,
): SlackEventEnvelope {
  return { type: 'event_callback', team_id: teamId, event };
}

function reply(overrides: Record<string, unknown> = {}): SlackEventEnvelope {
  return eventOf({
    type: 'message',
    user: 'UMANAGER',
    channel: CHECK_IN,
    ts: '1700000000.000500',
    thread_ts: 'ESC',
    text: 'Send a towel up',
    ...overrides,
  });
}

function click(
  data: string,
  overrides: Partial<SlackInteractionPayload> = {},
): SlackInteractionPayload {
  return {
    type: 'block_actions',
    team: { id: TEAM },
    user: { id: 'UMANAGER' },
    channel: { id: TRANSCRIPT },
    message: { ts: 'CONFIRM' },
    actions: [{ action_id: 'daisy_action_0_0', value: data }],
    ...overrides,
  };
}

beforeEach(() => {
  (logKpi as jest.Mock).mockReset();
});

describe('SlackWebhookService message events', () => {
  it('passes a thread reply in the check-in channel to the escalation flow', async () => {
    const { service, chat } = createHarness();

    await service.handleEvent(
      reply({ text: '<@UBOT> Send a towel up &amp; ice' }),
    );

    expect(chat.handleEscalationReply).toHaveBeenCalledWith({
      hotel: expect.objectContaining({ id: 'hotel-1' }),
      extractedPhone: '+14155550100',
      managerResponse: 'Send a towel up & ice',
    });
    expect(logKpi).toHaveBeenCalledWith({
      stat: KpiStat.SlackMessageReceived,
      value: 1,
      contextName: 'SlackWebhookService.handleEvent',
      clientId: HOTEL_PHONE,
    });
  });

  it('accepts a reply that was also sent to the channel and a file share', async () => {
    const { service, chat } = createHarness();

    await service.handleEvent(reply({ subtype: 'thread_broadcast' }));
    await service.handleEvent(reply({ subtype: 'file_share' }));

    expect(chat.handleEscalationReply).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a bot message', { bot_id: 'B1' }],
    ['the Daisy bot itself', { user: 'UBOT' }],
    ['an edited message', { subtype: 'message_changed' }],
    ['a deleted message', { subtype: 'message_deleted' }],
    ['a top-level post', { thread_ts: undefined }],
    ['the thread root itself', { thread_ts: '1700000000.000500' }],
    ['an empty reply', { text: '  ' }],
  ])('ignores %s', async (_name, overrides) => {
    const { service, chat, slack } = createHarness();

    await service.handleEvent(reply(overrides));

    expect(chat.handleEscalationReply).not.toHaveBeenCalled();
    expect(slack.sendMessage).not.toHaveBeenCalled();
  });

  it('ignores a reply to a message Daisy did not post', async () => {
    const { service, chat } = createHarness();

    await service.handleEvent(reply({ thread_ts: 'SOMEONE_ELSES' }));

    expect(chat.handleEscalationReply).not.toHaveBeenCalled();
  });

  it('ignores a channel that has no hotel and an unknown event type', async () => {
    const { service, chat } = createHarness();

    await service.handleEvent(reply({ channel: 'CUNKNOWN' }));
    await service.handleEvent(eventOf({ type: 'channel_created' }));
    await service.handleEvent({ type: 'url_verification' });

    expect(chat.handleEscalationReply).not.toHaveBeenCalled();
  });

  it('ignores a workspace other than the installed one', async () => {
    const { service, chat } = createHarness();

    await service.handleEvent({ ...reply(), team_id: 'TOTHER' });
    await service.handleEvent({ ...reply(), team_id: undefined });

    expect(chat.handleEscalationReply).not.toHaveBeenCalled();
    expect(logKpi).not.toHaveBeenCalled();
  });

  it('answers a transcript reply with a confirmation inside the thread', async () => {
    const { service, chat, slack } = createHarness();

    await service.handleEvent(
      reply({ channel: TRANSCRIPT, thread_ts: 'TR', text: 'See you at 3' }),
    );

    expect(chat.buildManagerReplyConfirmation).toHaveBeenCalledWith({
      hotel: expect.objectContaining({ id: 'hotel-1' }),
      guestPhone: '+14155550100',
      replyText: 'See you at 3',
    });
    expect(slack.sendMessage).toHaveBeenCalledWith({
      recipient: TRANSCRIPT,
      content: {
        message: CONFIRMATION_TEXT,
        actions: [[{ text: 'Send', data: 'mgr_send' }]],
        replyToMessageId: 'TR',
      },
    });
  });

  it('ignores a transcript reply when barge-in is off or the root is not a transcript', async () => {
    const { service, chat, slack } = createHarness();

    chat.isManagerBargeInEnabled.mockResolvedValueOnce(false);
    await service.handleEvent(reply({ channel: TRANSCRIPT, thread_ts: 'TR' }));
    await service.handleEvent(
      reply({ channel: TRANSCRIPT, thread_ts: 'NOPE' }),
    );

    expect(slack.sendMessage).not.toHaveBeenCalled();
  });
});

describe('SlackWebhookService reactions', () => {
  function reaction(name: string, channel = CHECK_IN): SlackEventEnvelope {
    return eventOf({
      type: 'reaction_added',
      user: 'UMANAGER',
      reaction: name,
      item: { type: 'message', channel, ts: 'ESC' },
    });
  }

  it.each([
    ['white_check_mark', ['✅']],
    ['+1', ['👍']],
    ['+1::skin-tone-3', ['👍']],
    ['custom_party', [':custom_party:']],
  ])('maps the Slack reaction %s to emojis', async (name, emojis) => {
    const { service, chat } = createHarness();

    await service.handleEvent(reaction(name));

    expect(chat.handleEscalationReaction).toHaveBeenCalledWith({
      hotel: expect.objectContaining({ id: 'hotel-1' }),
      externalMessageId: 'ESC',
      addedEmojis: emojis,
      user: 'UMANAGER',
    });
  });

  it('ignores reactions outside the check-in channel and on files', async () => {
    const { service, chat } = createHarness();

    await service.handleEvent(reaction('white_check_mark', TRANSCRIPT));
    await service.handleEvent(
      eventOf({
        type: 'reaction_added',
        reaction: 'white_check_mark',
        item: { type: 'file', channel: CHECK_IN, ts: 'ESC' },
      }),
    );
    await service.handleEvent({
      ...reaction('white_check_mark'),
      team_id: 'TOTHER',
    });

    expect(chat.handleEscalationReaction).not.toHaveBeenCalled();
  });
});

describe('SlackWebhookService block actions', () => {
  it('sends the manager reply from the confirmation and updates the message', async () => {
    const { service, chat, slack } = createHarness();

    await service.handleInteraction(click('mgr_send'));

    expect(chat.sendManagerReply).toHaveBeenCalledWith({
      hotel: expect.objectContaining({ id: 'hotel-1' }),
      guestPhone: '+14155550100',
      replyText: 'See you at 3',
      action: 'mgr_send',
    });
    expect(slack.editMessage).toHaveBeenCalledWith(TRANSCRIPT, 'CONFIRM', {
      message: '✅ Sent',
      actions: undefined,
    });
  });

  it('shows the failure on the message and rethrows when sending fails', async () => {
    const { service, chat, slack } = createHarness();
    chat.sendManagerReply.mockRejectedValue(new Error('twilio down'));

    await expect(service.handleInteraction(click('mgr_send'))).rejects.toThrow(
      'twilio down',
    );

    expect(slack.editMessage).toHaveBeenCalledWith(
      TRANSCRIPT,
      'CONFIRM',
      expect.objectContaining({ message: '❌ Failed to send: twilio down' }),
    );
  });

  it('does not send when the confirmation text is not stored', async () => {
    const { service, chat, slack } = createHarness();

    await service.handleInteraction(
      click('mgr_send', { message: { ts: 'GONE' } }),
    );

    expect(chat.sendManagerReply).not.toHaveBeenCalled();
    expect(slack.editMessage).toHaveBeenCalledWith(
      TRANSCRIPT,
      'GONE',
      expect.objectContaining({
        message: expect.stringContaining('Could not read this confirmation'),
      }),
    );
  });

  it('does not send from a channel that is not the transcript channel', async () => {
    const { service, chat } = createHarness();

    await service.handleInteraction(
      click('mgr_send', { channel: { id: CHECK_IN } }),
    );

    expect(chat.sendManagerReply).not.toHaveBeenCalled();
  });

  it('hands the guest back to the AI', async () => {
    const { service, chat } = createHarness();

    await service.handleInteraction(
      click('handback:+14155550100:+15551234567'),
    );

    expect(chat.handleHandback).toHaveBeenCalledWith({
      hotelFromChat: expect.objectContaining({ id: 'hotel-1' }),
      guestPhone: '+14155550100',
      assistantPhone: '+15551234567',
    });
  });

  it('resumes the AI and replaces the clicked message', async () => {
    const { service, chat, slack } = createHarness();

    await service.handleInteraction(
      click('resume_ai:+14155550100:+15551234567'),
    );

    expect(chat.handleResumeAi).toHaveBeenCalledWith({
      hotelFromChat: expect.objectContaining({ id: 'hotel-1' }),
      guestPhone: '+14155550100',
      assistantPhone: '+15551234567',
    });
    expect(slack.editMessage).toHaveBeenCalledWith(TRANSCRIPT, 'CONFIRM', {
      message: 'AI is back',
      actions: undefined,
    });
  });

  it('ignores clicks from another workspace, unknown data and other payload types', async () => {
    const { service, chat, slack } = createHarness();

    await service.handleInteraction(
      click('mgr_send', { team: { id: 'TOTHER' } }),
    );
    await service.handleInteraction(click('something_else'));
    await service.handleInteraction(click('handback:broken'));
    await service.handleInteraction({ type: 'view_submission' });
    await service.handleInteraction(click('mgr_send', { actions: [] }));

    expect(chat.sendManagerReply).not.toHaveBeenCalled();
    expect(chat.handleHandback).not.toHaveBeenCalled();
    expect(slack.editMessage).not.toHaveBeenCalled();
  });
});

describe('SlackWebhookService email escalations', () => {
  const ESCALATION_ID = '3f2b8c1e-5d47-4a9b-8e21-0c6f7a9d1b34';
  const CARD = {
    message: CONFIRMATION_TEXT,
    actions: [[{ text: 'Send', data: `esc_send:${ESCALATION_ID}` }]],
  };

  it('answers a reply to an email escalation with a card in the thread and sends nothing', async () => {
    const { service, chat, slack } = createHarness();
    chat.buildEmailEscalationReplyCard.mockResolvedValue(CARD);

    await service.handleEvent(reply());

    expect(chat.buildEmailEscalationReplyCard).toHaveBeenCalledWith({
      hotel: expect.objectContaining({ id: 'hotel-1' }),
      externalMessageId: 'ESC',
      text: 'Send a towel up',
    });
    expect(slack.sendMessage).toHaveBeenCalledWith({
      recipient: CHECK_IN,
      content: { ...CARD, replyToMessageId: 'ESC' },
    });
    expect(chat.handleEscalationReply).not.toHaveBeenCalled();
  });

  it('sends the card text from the click and replaces the card with the outcome', async () => {
    const { service, chat, outbound, slack } = createHarness();
    outbound.find.mockResolvedValue({ text: CONFIRMATION_TEXT });

    await service.handleInteraction(
      click(`esc_send:${ESCALATION_ID}`, { channel: { id: CHECK_IN } }),
    );

    expect(outbound.find).toHaveBeenCalledWith('slack', CHECK_IN, 'CONFIRM');
    expect(chat.handleEmailEscalationAction).toHaveBeenCalledWith({
      hotel: expect.objectContaining({ id: 'hotel-1' }),
      action: 'esc_send',
      escalationId: ESCALATION_ID,
      cardText: CONFIRMATION_TEXT,
    });
    expect(slack.editMessage).toHaveBeenCalledWith(CHECK_IN, 'CONFIRM', {
      message: '✅ Sent:\n\nSee you at 3',
      actions: undefined,
    });
  });

  it('resolves silently from the card', async () => {
    const { service, chat } = createHarness();

    await service.handleInteraction(
      click(`esc_silent:${ESCALATION_ID}`, { channel: { id: CHECK_IN } }),
    );

    expect(chat.handleEmailEscalationAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'esc_silent',
        escalationId: ESCALATION_ID,
      }),
    );
  });

  it('ignores a click from a channel that is not the check-in channel', async () => {
    const { service, chat, slack } = createHarness();

    await service.handleInteraction(click(`esc_send:${ESCALATION_ID}`));

    expect(chat.handleEmailEscalationAction).not.toHaveBeenCalled();
    expect(slack.editMessage).not.toHaveBeenCalled();
  });
});

describe('SlackWebhookService action logs', () => {
  it.each([
    ['handback:+14155550100:+15551234567'],
    ['resume_ai:+14155550100:+15551234567'],
    ['handback:+14155550100'],
  ])('does not write the guest phone of %s to the logs', async (data) => {
    const { service } = createHarness();
    const info = jest.spyOn(logger, 'info');
    const error = jest.spyOn(logger, 'error');

    await service.handleInteraction(click(data));

    const logged = [...info.mock.calls, ...error.mock.calls]
      .map((call) => String(call[0]))
      .join('\n');
    expect(logged).toContain(data.split(':')[0]);
    expect(logged).not.toContain('+14155550100');
    jest.restoreAllMocks();
  });
});

describe('SlackWebhookService link and join', () => {
  it('answers "@Daisy link" with the channel id, even for a channel no hotel owns', async () => {
    const { service, api } = createHarness();

    await service.handleEvent(
      eventOf({
        type: 'app_mention',
        user: 'UMANAGER',
        channel: 'CNEW',
        ts: '1700000000.000700',
        text: '<@UBOT> link',
      }),
    );

    expect(api.calls).toHaveLength(1);
    expect(api.messages[0]).toMatchObject({
      channel: 'CNEW',
      threadTs: '1700000000.000700',
      token: 'xoxb-test',
    });
    expect(api.messages[0].text).toContain('Channel ID: CNEW');
  });

  it('ignores other mentions', async () => {
    const { service, api } = createHarness();

    await service.handleEvent(
      eventOf({
        type: 'app_mention',
        channel: 'CNEW',
        ts: '1',
        text: '<@UBOT> hello',
      }),
    );

    expect(api.calls).toHaveLength(0);
  });

  it('welcomes the bot itself when it joins a channel, not other members', async () => {
    const { service, api } = createHarness();

    await service.handleEvent(
      eventOf({
        type: 'member_joined_channel',
        user: 'UOTHER',
        channel: 'CNEW',
      }),
    );
    expect(api.calls).toHaveLength(0);

    await service.handleEvent(
      eventOf({ type: 'member_joined_channel', user: 'UBOT', channel: 'CNEW' }),
    );
    expect(api.messages).toHaveLength(1);
    expect(api.messages[0].text).toContain('CNEW');
  });
});

describe('SlackWebhookService uninstall', () => {
  it.each(['app_uninstalled', 'tokens_revoked'])(
    'disables the workspace on %s',
    async (type) => {
      const { service, disableWorkspace } = createHarness();

      await service.handleEvent(eventOf({ type }));

      expect(disableWorkspace).toHaveBeenCalledWith(TEAM);
      expect(logKpi).toHaveBeenCalledWith({
        stat: KpiStat.SlackInstallRevoked,
        value: 1,
        contextName: 'SlackWebhookService.handleRevoked',
        clientId: HOTEL_PHONE,
      });
    },
  );

  it('ignores tokens_revoked that only concerns user tokens', async () => {
    const { service, disableWorkspace } = createHarness();

    await service.handleEvent(
      eventOf({ type: 'tokens_revoked', tokens: { oauth: ['U1'], bot: [] } }),
    );

    expect(disableWorkspace).not.toHaveBeenCalled();
  });
});
