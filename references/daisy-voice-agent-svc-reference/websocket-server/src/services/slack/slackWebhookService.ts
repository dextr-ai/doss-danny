import { Hotel } from '../../models/Hotel';
import { ChatOutboundMessageRepository } from '../../repositories/ChatOutboundMessageRepository';
import { HotelRepository } from '../../repositories/HotelRepository';
import { KpiStat, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import {
  ChatInteractionService,
  ManagerReplyConfirmation,
} from '../chat/chatInteractionService';
import {
  extractGuestPhoneFromTranscriptText,
  looksLikeTranscriptText,
  parseHandbackCallbackData,
} from '../chat/chatMessageParsing';
import escalationService from '../escalation/escalationService';
import { hotelConfigurationService } from '../hotelConfiguration/hotelConfigurationService';
import { notificationFactory } from '../notification/notificationFactory';
import { NotificationType } from '../notification/notificationType';
import {
  escapeSlackText,
  SLACK_ACTION_ID_PREFIX,
  slackTextToPlain,
} from '../notification/slackFormatting';
import {
  SLACK_PROVIDER,
  SlackNotificationService,
} from '../notification/slackNotificationService';
import { NotificationChatContent } from '../notification/types';
import {
  isManagerReplyConfirmCallback,
  parseEscalationCardCallback,
  parseManagerReplyConfirmation,
} from '../telegram/managerReplyConfirmationFormat';
import { HttpSlackApiClient, SlackApiClient } from './slackApiClient';
import {
  getSlackTokenResolver,
  SlackChannelInstall,
  SlackTokenResolver,
} from './slackTokenResolver';

/** Reaction names Slack sends, mapped to the emojis hotels list in `allowed_emojis`. */
const SLACK_REACTION_EMOJIS: Record<string, string[]> = {
  white_check_mark: ['✅'],
  heavy_check_mark: ['✔️', '✔'],
  '+1': ['👍'],
  thumbsup: ['👍'],
  heart: ['❤️', '❤'],
  eyes: ['👀'],
  ok_hand: ['👌'],
  raised_hands: ['🙌'],
  '100': ['💯'],
  tada: ['🎉'],
};

/** Message subtypes that still carry something a person typed. */
const ACCEPTED_MESSAGE_SUBTYPES = new Set(['thread_broadcast', 'file_share']);

export interface SlackEvent {
  type?: string;
  subtype?: string;
  user?: string;
  bot_id?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
  channel?: string;
  reaction?: string;
  item?: { type?: string; channel?: string; ts?: string };
  tokens?: { oauth?: string[]; bot?: string[] };
}

export interface SlackEventEnvelope {
  type?: string;
  team_id?: string;
  event_id?: string;
  event?: SlackEvent;
}

export interface SlackInteractionPayload {
  type?: string;
  team?: { id?: string };
  user?: { id?: string; name?: string; username?: string };
  channel?: { id?: string };
  container?: { channel_id?: string; message_ts?: string };
  message?: { ts?: string };
  actions?: Array<{ action_id?: string; value?: string }>;
}

/** Handback and resume actions carry guest phone numbers, so only the kind is logged. */
function actionKind(data: string): string {
  return data.split(':')[0];
}

type SlackChat = Pick<SlackNotificationService, 'sendMessage' | 'editMessage'>;

/**
 * Handles what Slack delivers for the Daisy bot: replies in escalation /
 * transcript channels, reactions, button clicks, channel joins and
 * uninstalls. The request signature is validated by the controller before
 * this runs.
 */
export class SlackWebhookService {
  constructor(
    private hotelRepository: Pick<HotelRepository, 'findById'>,
    private chatInteractionService: ChatInteractionService,
    private outboundMessages: ChatOutboundMessageRepository,
    private resolver: SlackTokenResolver,
    private api: SlackApiClient,
    private getSlackChat: () => SlackChat,
    private disableWorkspace: (teamId: string) => Promise<string[]>,
  ) {}

  public async handleEvent(envelope: SlackEventEnvelope): Promise<void> {
    const event = envelope.event;
    if (envelope.type !== 'event_callback' || !event?.type) {
      return;
    }

    switch (event.type) {
      case 'message':
        await this.handleMessage(envelope.team_id, event);
        break;
      case 'reaction_added':
        await this.handleReaction(envelope.team_id, event);
        break;
      case 'app_mention':
        await this.handleAppMention(envelope.team_id, event);
        break;
      case 'member_joined_channel':
        await this.handleBotJoined(envelope.team_id, event);
        break;
      case 'app_uninstalled':
      case 'tokens_revoked':
        await this.handleRevoked(envelope.team_id, event);
        break;
      default:
        logger.info(`SlackWebhookService: Ignoring event type ${event.type}`);
    }
  }

  public async handleInteraction(
    payload: SlackInteractionPayload,
  ): Promise<void> {
    if (payload.type !== 'block_actions') {
      return;
    }
    const channelId = payload.channel?.id ?? payload.container?.channel_id;
    const clickedMessageId =
      payload.message?.ts ?? payload.container?.message_ts;
    const data = payload.actions?.find((action) =>
      action.action_id?.startsWith(SLACK_ACTION_ID_PREFIX),
    )?.value;
    if (!channelId || !data) {
      return;
    }

    const install = await this.installFor(channelId, payload.team?.id);
    if (!install) {
      return;
    }
    this.logReceived(install);
    await this.handleAction(install, channelId, clickedMessageId, data);
  }

  private async handleMessage(
    teamId: string | undefined,
    event: SlackEvent,
  ): Promise<void> {
    if (
      event.bot_id ||
      (event.subtype && !ACCEPTED_MESSAGE_SUBTYPES.has(event.subtype))
    ) {
      return;
    }
    // New top-level posts are ignored: only a reply in a thread can answer an escalation or transcript.
    if (
      !event.channel ||
      !event.ts ||
      !event.thread_ts ||
      event.thread_ts === event.ts
    ) {
      return;
    }

    const install = await this.installFor(event.channel, teamId);
    if (!install || event.user === install.botUserId) {
      return;
    }
    this.logReceived(install);

    const text = slackTextToPlain(event.text ?? '');
    if (!text) {
      logger.info('SlackWebhookService: Empty reply — ignoring');
      return;
    }

    const hotel = install.hotel;
    if (hotel.telegram_check_in_group_id === event.channel) {
      await this.handleEscalationReply(
        hotel,
        event.channel,
        event.thread_ts,
        text,
      );
      return;
    }
    if (hotel.telegram_transcript_group_id === event.channel) {
      await this.handleTranscriptReply(
        hotel,
        event.channel,
        event.thread_ts,
        text,
      );
      return;
    }

    logger.info(
      `SlackWebhookService: Channel ${event.channel} is not a configured check-in or transcript channel`,
    );
  }

  private async handleEscalationReply(
    hotel: Hotel,
    channelId: string,
    rootId: string,
    managerResponse: string,
  ): Promise<void> {
    // An email escalation's reply is previewed as the email it will go out as; Send follows from the card.
    const card =
      await this.chatInteractionService.buildEmailEscalationReplyCard({
        hotel,
        externalMessageId: rootId,
        text: managerResponse,
      });
    if (card) {
      await this.getSlackChat().sendMessage({
        recipient: channelId,
        content: { ...card, replyToMessageId: rootId },
      });
      return;
    }

    const original = await this.outboundMessages.find(
      SLACK_PROVIDER,
      channelId,
      rootId,
    );
    if (!original) {
      logger.info(
        `SlackWebhookService: Reply to ${rootId} is not to a message Daisy posted — ignoring`,
      );
      return;
    }
    const extractedPhone = extractGuestPhoneFromTranscriptText(original.text);
    if (!extractedPhone) {
      logger.error(
        `SlackWebhookService: No phone number found in message ${rootId}`,
      );
      return;
    }

    await this.chatInteractionService.handleEscalationReply({
      hotel,
      extractedPhone,
      managerResponse,
    });
  }

  private async handleTranscriptReply(
    hotel: Hotel,
    channelId: string,
    rootId: string,
    replyText: string,
  ): Promise<void> {
    if (!(await this.chatInteractionService.isManagerBargeInEnabled(hotel))) {
      logger.info(
        `SlackWebhookService: Manager barge-in not enabled for hotel ${hotel.id} — ignoring reply`,
      );
      return;
    }

    const original = await this.outboundMessages.find(
      SLACK_PROVIDER,
      channelId,
      rootId,
    );
    if (!original || !looksLikeTranscriptText(original.text)) {
      logger.info(
        'SlackWebhookService: Reply is not to a Daisy transcript message — ignoring',
      );
      return;
    }
    const guestPhone = extractGuestPhoneFromTranscriptText(original.text);
    if (!guestPhone) {
      logger.error(
        `SlackWebhookService: No guest phone in transcript message ${rootId}`,
      );
      return;
    }

    const confirmation: ManagerReplyConfirmation =
      await this.chatInteractionService.buildManagerReplyConfirmation({
        hotel,
        guestPhone,
        replyText,
      });

    await this.getSlackChat().sendMessage({
      recipient: channelId,
      content: {
        message: confirmation.message,
        actions: confirmation.actions,
        replyToMessageId: rootId,
      },
    });
  }

  private async handleReaction(
    teamId: string | undefined,
    event: SlackEvent,
  ): Promise<void> {
    const channelId = event.item?.channel;
    const messageId = event.item?.ts;
    if (event.item?.type !== 'message' || !channelId || !messageId) {
      return;
    }

    const install = await this.installFor(channelId, teamId);
    if (!install) {
      return;
    }
    if (install.hotel.telegram_check_in_group_id !== channelId) {
      logger.info(
        `SlackWebhookService: Reaction in ${channelId}, which is not the check-in channel of hotel ${install.hotel.id}`,
      );
      return;
    }

    // `+1::skin-tone-3` is the reaction `+1` with a skin tone.
    const name = (event.reaction ?? '').split('::')[0];
    const addedEmojis = SLACK_REACTION_EMOJIS[name] ?? [`:${name}:`];

    await this.chatInteractionService.handleEscalationReaction({
      hotel: install.hotel,
      externalMessageId: messageId,
      addedEmojis,
      user: event.user ?? 'unknown',
    });
  }

  /** `@Daisy link` answers with the channel ID, even in a channel no hotel uses yet. */
  private async handleAppMention(
    teamId: string | undefined,
    event: SlackEvent,
  ): Promise<void> {
    if (!teamId || !event.channel || !event.ts) {
      return;
    }
    if (slackTextToPlain(event.text ?? '').toLowerCase() !== 'link') {
      return;
    }

    const workspace = await this.resolver.lookupByTeam(teamId);
    if (!workspace) {
      logger.warn(
        `SlackWebhookService: No enabled install for workspace ${teamId} — cannot answer link`,
      );
      return;
    }
    await this.api.call('chat.postMessage', workspace.botToken, {
      channel: event.channel,
      thread_ts: event.thread_ts ?? event.ts,
      text:
        'This channel can be used with Daisy.\n\n' +
        'To use another channel, mention Daisy there and write "link".\n\n' +
        `Channel ID: ${escapeSlackText(event.channel)}`,
    });
  }

  private async handleBotJoined(
    teamId: string | undefined,
    event: SlackEvent,
  ): Promise<void> {
    if (!teamId || !event.channel || !event.user) {
      return;
    }
    const workspace = await this.resolver.lookupByTeam(teamId);
    if (!workspace || event.user !== workspace.botUserId) {
      return;
    }
    await this.api.call('chat.postMessage', workspace.botToken, {
      channel: event.channel,
      text:
        'Daisy is installed in this channel. The channel ID is:\n' +
        `${escapeSlackText(event.channel)}\n\n` +
        'To use another channel, invite Daisy there, mention it and write "link".',
    });
  }

  private async handleRevoked(
    teamId: string | undefined,
    event: SlackEvent,
  ): Promise<void> {
    // A `tokens_revoked` without bot tokens only concerns users who authorized the app.
    if (
      event.type === 'tokens_revoked' &&
      event.tokens &&
      !event.tokens.bot?.length
    ) {
      return;
    }
    if (!teamId) {
      return;
    }

    const hotelIds = await this.disableWorkspace(teamId);
    this.resolver.clearCache();
    logger.info(
      `SlackWebhookService: ${event.type} for workspace ${teamId} — disabled the install of ${hotelIds.length} hotel(s)`,
    );
    for (const hotelId of hotelIds) {
      const hotel = await this.hotelRepository.findById(hotelId);
      logKpi({
        stat: KpiStat.SlackInstallRevoked,
        value: 1,
        contextName: 'SlackWebhookService.handleRevoked',
        clientId: hotel?.assistant_phone_number,
      });
    }
  }

  /** A button click: the action's `value` holds what the button was built with. */
  private async handleAction(
    install: SlackChannelInstall,
    channelId: string,
    clickedMessageId: string | undefined,
    data: string,
  ): Promise<void> {
    logger.info(`SlackWebhookService: Received action: ${actionKind(data)}`);

    if (data.startsWith('handback:') || data.startsWith('resume_ai:')) {
      const phones = parseHandbackCallbackData(data);
      if (!phones) {
        logger.error(
          `SlackWebhookService: Malformed action data for ${actionKind(data)}`,
        );
        return;
      }
      const hotelFromChat =
        install.hotel.telegram_transcript_group_id === channelId
          ? install.hotel
          : null;
      if (data.startsWith('handback:')) {
        await this.chatInteractionService.handleHandback({
          hotelFromChat,
          ...phones,
        });
        return;
      }
      const switched = await this.chatInteractionService.handleResumeAi({
        hotelFromChat,
        ...phones,
      });
      if (switched && clickedMessageId) {
        await this.updateClickedMessage(
          channelId,
          clickedMessageId,
          this.chatInteractionService.resumeAiUi().text,
        );
      }
      return;
    }

    if (isManagerReplyConfirmCallback(data)) {
      await this.handleManagerReplyConfirm(
        install,
        channelId,
        clickedMessageId,
        data,
      );
      return;
    }

    const escalationCard = parseEscalationCardCallback(data);
    if (escalationCard) {
      await this.handleEscalationCardAction(
        install,
        channelId,
        clickedMessageId,
        escalationCard,
      );
      return;
    }

    logger.warn(`SlackWebhookService: Unknown action ${actionKind(data)}`);
  }

  /** Send or Resolve Silently on an email escalation's confirmation card. */
  private async handleEscalationCardAction(
    install: SlackChannelInstall,
    channelId: string,
    clickedMessageId: string | undefined,
    card: NonNullable<ReturnType<typeof parseEscalationCardCallback>>,
  ): Promise<void> {
    const hotel = install.hotel;
    if (!clickedMessageId || hotel.telegram_check_in_group_id !== channelId) {
      logger.error(
        `SlackWebhookService: Channel ${channelId} is not the check-in channel of hotel ${hotel.id}`,
      );
      return;
    }
    const stored = await this.outboundMessages.find(
      SLACK_PROVIDER,
      channelId,
      clickedMessageId,
    );
    const ui = await this.chatInteractionService.handleEmailEscalationAction({
      hotel,
      ...card,
      cardText: stored?.text ?? '',
    });
    await this.updateClickedMessage(
      channelId,
      clickedMessageId,
      ui.text,
      ui.actions,
    );
  }

  private async handleManagerReplyConfirm(
    install: SlackChannelInstall,
    channelId: string,
    clickedMessageId: string | undefined,
    action: Parameters<ChatInteractionService['sendManagerReply']>[0]['action'],
  ): Promise<void> {
    const stored = clickedMessageId
      ? await this.outboundMessages.find(
          SLACK_PROVIDER,
          channelId,
          clickedMessageId,
        )
      : null;
    const parsed = stored ? parseManagerReplyConfirmation(stored.text) : null;
    if (!clickedMessageId || !parsed) {
      logger.warn(
        'SlackWebhookService: Could not read the confirmation message for this action',
      );
      if (clickedMessageId) {
        await this.updateClickedMessage(
          channelId,
          clickedMessageId,
          '⚠️ Could not read this confirmation. Reply to the transcript message again.',
        );
      }
      return;
    }

    const hotel = install.hotel;
    if (hotel.telegram_transcript_group_id !== channelId) {
      logger.error(
        `SlackWebhookService: Channel ${channelId} is not the transcript channel of hotel ${hotel.id}`,
      );
      return;
    }

    try {
      await this.chatInteractionService.sendManagerReply({
        hotel,
        guestPhone: parsed.guestPhone,
        replyText: parsed.replyText,
        action,
      });
    } catch (error) {
      await this.updateClickedMessage(
        channelId,
        clickedMessageId,
        `❌ Failed to send: ${(error as Error).message}`,
      );
      throw error;
    }

    try {
      const ui = await this.chatInteractionService.buildManagerReplySentUi({
        hotel,
        guestPhone: parsed.guestPhone,
        action,
      });
      await this.updateClickedMessage(
        channelId,
        clickedMessageId,
        ui.text,
        ui.actions,
      );
    } catch (uiError) {
      logger.error(
        `SlackWebhookService: SMS sent but failed to update Slack UI: ${(uiError as Error).message}`,
      );
    }
  }

  private async updateClickedMessage(
    channelId: string,
    messageId: string,
    text: string,
    actions?: NotificationChatContent['actions'],
  ): Promise<void> {
    try {
      await this.getSlackChat().editMessage(channelId, messageId, {
        message: text,
        actions,
      });
    } catch (error) {
      logger.warn(
        `SlackWebhookService: Failed to update message ${messageId}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Finds the install behind a channel and rejects activity from a workspace
   * other than the one the hotel installed the app in.
   * @returns null when the activity must be ignored
   */
  private async installFor(
    channelId: string,
    teamId: string | undefined,
  ): Promise<SlackChannelInstall | null> {
    const install = await this.resolver.lookup(channelId);
    if (!install) {
      logger.info(
        `SlackWebhookService: Channel ${channelId} does not belong to a hotel with a Slack install — ignoring`,
      );
      return null;
    }
    if (!teamId || install.teamId !== teamId) {
      logger.warn(
        `SlackWebhookService: Workspace ${teamId} does not match the workspace installed for channel ${channelId} — ignoring`,
      );
      return null;
    }
    return install;
  }

  private logReceived(install: SlackChannelInstall): void {
    logKpi({
      stat: KpiStat.SlackMessageReceived,
      value: 1,
      contextName: 'SlackWebhookService.handleEvent',
      clientId: install.hotel.assistant_phone_number,
    });
  }
}

let singleton: SlackWebhookService | undefined;

export function getSlackWebhookService(): SlackWebhookService {
  singleton ??= new SlackWebhookService(
    new HotelRepository(),
    new ChatInteractionService(
      new HotelRepository(),
      hotelConfigurationService,
      escalationService,
    ),
    new ChatOutboundMessageRepository(),
    getSlackTokenResolver(),
    new HttpSlackApiClient(),
    () =>
      notificationFactory.createNotificationService(
        NotificationType.SLACK,
      ) as SlackNotificationService,
    (teamId) =>
      hotelConfigurationService.disableSlackConfigurationByTeamId(teamId),
  );
  return singleton;
}
