const mockPost = jest.fn();

jest.mock('@/utils/httpClient', () => ({
  createHttpClient: jest.fn(() => ({
    get: jest.fn(),
    post: mockPost,
    interceptors: {
      request: { use: jest.fn() },
      response: { use: jest.fn() },
    },
  })),
}));

jest.mock('@/utils/kpiLogger', () => ({
  ...jest.requireActual('@/utils/kpiLogger'),
  logKpi: jest.fn(),
}));

jest.mock('@/config', () => ({
  __esModule: true,
  default: {
    ...jest.requireActual('@/config').default,
    SUPPORT_OPS_API_KEY: 'support-ops-token',
  },
}));

// The SMS to the guest goes out through the session (Twilio, conversation history).
jest.mock('@/services/session/SessionService', () => ({
  __esModule: true,
  default: {
    getInProgressSmsSessionForHotel: jest.fn(),
    getSessionById: jest.fn(),
    isSessionInEffectiveDirectMode: jest.fn(),
    sendManagerReplySmsForPhone: jest.fn(),
    sendManagerReplyAndReleaseToAi: jest.fn(),
    setChatRoutingMode: jest.fn(),
  },
}));

import { EscalationStatus } from '@/dtos/enum/EscalationStatus';
import { ChannelRepository } from '@/repositories/ChannelRepository';
import { ChatOutboundMessageRepository } from '@/repositories/ChatOutboundMessageRepository';
import { EscalationRepository } from '@/repositories/EscalationRepository';
import { HotelConfigurationRepository } from '@/repositories/HotelConfigurationRepository';
import { HotelRepository } from '@/repositories/HotelRepository';
import { ChatInteractionService } from '@/services/chat/chatInteractionService';
import { EscalationService } from '@/services/escalation/escalationService';
import { HotelService } from '@/services/hotel/hotelService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { NotificationType } from '@/services/notification/notificationType';
import { SlackNotificationService } from '@/services/notification/slackNotificationService';
import sessionService from '@/services/session/SessionService';
import { DbSlackTokenResolver } from '@/services/slack/slackTokenResolver';
import {
  SlackEventEnvelope,
  SlackWebhookService,
} from '@/services/slack/slackWebhookService';
import { MGR_CALLBACK } from '@/services/telegram/managerReplyConfirmationFormat';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';
import { StubSlackApiClient } from '@/test/stubs/StubSlackApiClient';
import { encrypt } from '@/utils/encryption';
import { KpiStat, logKpi } from '@/utils/kpiLogger';
import { randomUUID } from 'node:crypto';

const { hotelId, assistantPhoneNumber } = RESERVATION_FLOW_FIXTURE_IDS;

const TEAM = 'T1';
const BOT_USER = 'UBOT';
const BOT_TOKEN = 'xoxb-hotel-workspace';
const ESCALATION_CHANNEL = 'C0ESCALATIONS';
const TRANSCRIPT_CHANNEL = 'C0TRANSCRIPTS';
const ESCALATION_AGENT_URL =
  'https://support-ops.example.com/webhook/sms/manager-escalation-response';
const GUEST_PHONE = '+14155550100';

const sessionMock = jest.mocked(sessionService);

/** pg-mem hands jsonb columns back as text; Postgres returns them parsed. */
class ParsedJsonHotelConfigurationRepository extends HotelConfigurationRepository {
  async findByHotelId(hotelId: string) {
    const configuration = await super.findByHotelId(hotelId);
    if (typeof configuration?.escalation_report_configuration === 'string') {
      configuration.escalation_report_configuration = JSON.parse(
        configuration.escalation_report_configuration,
      );
    }
    return configuration;
  }
}

describe('Slack business flows (pg-mem, stubbed Slack API)', () => {
  const ctx = installPgMemTestContext();
  let slack: StubSlackApiClient;
  let resolver: DbSlackTokenResolver;
  let notifier: SlackNotificationService;
  let webhook: SlackWebhookService;
  let escalations: EscalationService;
  let hotelConfigurationRepository: ParsedJsonHotelConfigurationRepository;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockPost.mockResolvedValue({ status: 200 });
    sessionMock.getInProgressSmsSessionForHotel.mockResolvedValue(null);
    sessionMock.sendManagerReplySmsForPhone.mockResolvedValue(undefined);

    const knex = ctx.knex;
    const hotelRepository = new HotelRepository(knex);
    hotelConfigurationRepository = new ParsedJsonHotelConfigurationRepository(
      knex,
    );
    const outboundMessages = new ChatOutboundMessageRepository(knex);

    slack = new StubSlackApiClient();
    resolver = new DbSlackTokenResolver(
      hotelRepository,
      hotelConfigurationRepository,
    );
    notifier = new SlackNotificationService({
      api: slack,
      resolver,
      outboundMessages,
      hotels: hotelRepository,
      sleep: () => Promise.resolve(),
      mirror: { mirror: () => Promise.resolve() },
    });

    const hotelConfigurationService = new HotelConfigurationService(
      hotelConfigurationRepository,
      hotelRepository,
      {} as never,
    );
    escalations = new EscalationService(
      new EscalationRepository(knex),
      new HotelService(
        hotelRepository,
        hotelConfigurationRepository,
        new ChannelRepository(knex),
      ),
      {
        getChatService: (type) => {
          if (type !== NotificationType.SLACK) {
            throw new Error(`Unexpected notification type ${type}`);
          }
          return notifier;
        },
      },
      {} as never,
      hotelConfigurationService,
    );
    webhook = new SlackWebhookService(
      hotelRepository,
      new ChatInteractionService(
        hotelRepository,
        hotelConfigurationService,
        escalations,
      ),
      outboundMessages,
      resolver,
      slack,
      () => notifier,
      (teamId) =>
        hotelConfigurationService.disableSlackConfigurationByTeamId(teamId),
    );

    await knex('hotels').where({ id: hotelId }).update({
      notification_type: 'slack',
      telegram_check_in_group_id: ESCALATION_CHANNEL,
      telegram_transcript_group_id: TRANSCRIPT_CHANNEL,
    });
    await knex('hotel_configurations')
      .where({ hotel_id: hotelId })
      .update({
        escalation_agent_url: ESCALATION_AGENT_URL,
        enable_manager_barge_in: true,
        escalation_report_configuration: {
          period_hours: 24,
          reporting_time: '19:00',
          cron_window_minutes: 15,
          reminder_delay_minutes: 30,
          reminder_resend_count: 2,
          allowed_emojis: ['👍'],
        },
      });
  });

  function installApp() {
    return hotelConfigurationRepository.saveSlackConfiguration(hotelId, {
      botToken: encrypt(BOT_TOKEN),
      teamId: TEAM,
      teamName: 'Hotel Workspace',
      botUserId: BOT_USER,
      scopes: ['chat:write'],
      installedAt: new Date().toISOString(),
    });
  }

  function eventOf(event: SlackEventEnvelope['event']): SlackEventEnvelope {
    return { type: 'event_callback', team_id: TEAM, event };
  }

  function replyInThread(channel: string, rootTs: string, text: string) {
    return eventOf({
      type: 'message',
      user: 'UMANAGER',
      channel,
      ts: '1700009999.000001',
      thread_ts: rootTs,
      text,
    });
  }

  function reactTo(channel: string, ts: string, reaction: string) {
    return eventOf({
      type: 'reaction_added',
      user: 'UMANAGER',
      reaction,
      item: { type: 'message', channel, ts },
    });
  }

  function clickButton(channel: string, messageTs: string, data: string) {
    return webhook.handleInteraction({
      type: 'block_actions',
      team: { id: TEAM },
      user: { id: 'UMANAGER' },
      channel: { id: channel },
      message: { ts: messageTs },
      actions: [{ action_id: 'daisy_action_0_0', value: data }],
    });
  }

  function kpiCount(stat: string): number {
    return (logKpi as jest.Mock).mock.calls.filter(
      ([args]) => args.stat === stat,
    ).length;
  }

  describe('installing the app', () => {
    it('cannot deliver before the hotel has installed the app', async () => {
      await expect(
        notifier.sendMessage({
          recipient: ESCALATION_CHANNEL,
          content: { message: 'Too early' },
        }),
      ).rejects.toThrow(/No Slack install found/);

      expect(slack.calls).toHaveLength(0);
      expect(kpiCount(KpiStat.SlackMessageSendFailed)).toBe(1);
    });

    it('delivers to the channel with the hotel workspace token once installed', async () => {
      await installApp();

      await notifier.sendMessage({
        recipient: ESCALATION_CHANNEL,
        content: { message: '<b>Guest</b> is waiting', parseMode: 'HTML' },
      });

      const [delivered] = slack.inChannel(ESCALATION_CHANNEL);
      expect(delivered.token).toBe(BOT_TOKEN);
      expect(slack.textOf(delivered)).toBe('*Guest* is waiting');
      expect(kpiCount(KpiStat.SlackMessageSent)).toBe(1);
    });

    it('answers "@Daisy link" in a channel no hotel uses yet', async () => {
      await installApp();

      await webhook.handleEvent(
        eventOf({
          type: 'app_mention',
          user: 'UMANAGER',
          channel: 'CNEWCHANNEL',
          ts: '1700000500.000001',
          text: '<@UBOT> link',
        }),
      );

      const [answer] = slack.inChannel('CNEWCHANNEL');
      expect(answer.threadTs).toBe('1700000500.000001');
      expect(answer.text).toContain('CNEWCHANNEL');
      expect(answer.token).toBe(BOT_TOKEN);
    });

    it('stops delivering after the workspace uninstalls the app', async () => {
      await installApp();

      await webhook.handleEvent(eventOf({ type: 'app_uninstalled' }));

      const stored =
        await hotelConfigurationRepository.findSlackConfigurationByHotelId(
          hotelId,
        );
      expect(stored!.disabledAt).toEqual(expect.any(String));
      await expect(
        notifier.sendMessage({
          recipient: ESCALATION_CHANNEL,
          content: { message: 'After uninstall' },
        }),
      ).rejects.toThrow(/disabled/);
      expect(kpiCount(KpiStat.SlackInstallRevoked)).toBe(1);
    });

    it('disables the install when Slack rejects the token during a send', async () => {
      await installApp();
      slack.failNextWith = ['token_revoked'];

      await expect(
        notifier.sendMessage({
          recipient: ESCALATION_CHANNEL,
          content: { message: 'Hello' },
        }),
      ).rejects.toThrow(/rejected the bot token/);

      const stored =
        await hotelConfigurationRepository.findSlackConfigurationByHotelId(
          hotelId,
        );
      expect(stored!.disabledAt).toEqual(expect.any(String));
    });

    it('ignores events from a workspace other than the installed one', async () => {
      await installApp();
      await escalations.handleEscalation(
        {
          full_name: 'Jane Guest',
          phone_number: GUEST_PHONE,
          message: 'Needs a towel',
          status: EscalationStatus.OPEN,
          session_id: randomUUID(),
        },
        assistantPhoneNumber,
      );
      const [posted] = slack.inChannel(ESCALATION_CHANNEL);

      await webhook.handleEvent({
        ...replyInThread(ESCALATION_CHANNEL, posted.ts, 'Not from us'),
        team_id: 'TOTHER',
      });

      expect(mockPost).not.toHaveBeenCalled();
    });
  });

  describe('escalation of a Slack hotel', () => {
    const escalationInput = {
      full_name: 'Jane Guest',
      phone_number: GUEST_PHONE,
      message: 'Needs a towel',
      status: EscalationStatus.OPEN,
      session_id: randomUUID(),
    };

    function findEscalation() {
      return ctx.knex('escalations').where({ hotel_id: hotelId }).first();
    }

    async function raiseEscalation() {
      await installApp();
      const escalation = await escalations.handleEscalation(
        escalationInput,
        assistantPhoneNumber,
      );
      const [posted] = slack.inChannel(ESCALATION_CHANNEL);
      return { escalation, posted };
    }

    it('posts the escalation to the escalation channel and remembers the Slack message', async () => {
      const { escalation, posted } = await raiseEscalation();

      expect(slack.textOf(posted)).toContain('Needs a towel');
      expect(slack.textOf(posted)).toContain(`Customer Phone: ${GUEST_PHONE}`);
      expect(await findEscalation()).toMatchObject({
        id: escalation.id,
        status: EscalationStatus.OPEN,
        external_message_id: posted.ts,
      });
    });

    it('sends the manager thread reply on to the guest', async () => {
      const { posted } = await raiseEscalation();

      await webhook.handleEvent(
        replyInThread(
          ESCALATION_CHANNEL,
          posted.ts,
          '<@UBOT> Towels are on the way',
        ),
      );

      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(mockPost).toHaveBeenCalledWith(
        ESCALATION_AGENT_URL,
        expect.objectContaining({
          customer_phone_number: GUEST_PHONE,
          manager_response: 'Towels are on the way',
          hotel_name: RESERVATION_FLOW_FIXTURE_IDS.hotelName,
        }),
        expect.objectContaining({
          headers: expect.objectContaining({ token: 'support-ops-token' }),
        }),
      );
      expect(kpiCount(KpiStat.SlackMessageReceived)).toBe(1);
    });

    it('marks the escalation DONE when a manager reacts with the hotel emoji', async () => {
      const { posted } = await raiseEscalation();

      await webhook.handleEvent(
        reactTo(ESCALATION_CHANNEL, posted.ts, '+1::skin-tone-2'),
      );

      expect((await findEscalation()).status).toBe(EscalationStatus.DONE);
    });

    it('takes the escalation from posted to replied to DONE', async () => {
      const { posted } = await raiseEscalation();

      await webhook.handleEvent(
        replyInThread(ESCALATION_CHANNEL, posted.ts, 'Towels are on the way'),
      );
      expect((await findEscalation()).status).toBe(EscalationStatus.OPEN);

      await webhook.handleEvent(reactTo(ESCALATION_CHANNEL, posted.ts, '+1'));

      expect(mockPost).toHaveBeenCalledTimes(1);
      expect((await findEscalation()).status).toBe(EscalationStatus.DONE);
    });

    it('leaves the escalation OPEN for a reaction the hotel did not list', async () => {
      const { posted } = await raiseEscalation();

      await webhook.handleEvent(reactTo(ESCALATION_CHANNEL, posted.ts, 'rage'));

      expect((await findEscalation()).status).toBe(EscalationStatus.OPEN);
    });

    it('leaves the escalation OPEN when the reaction is on another message', async () => {
      await raiseEscalation();

      await webhook.handleEvent(
        reactTo(ESCALATION_CHANNEL, '1700000000.999999', '+1'),
      );

      expect((await findEscalation()).status).toBe(EscalationStatus.OPEN);
    });

    it('ignores a reply to a message Daisy did not post', async () => {
      await raiseEscalation();

      await webhook.handleEvent(
        replyInThread(ESCALATION_CHANNEL, '1700000000.999999', 'Hello?'),
      );

      expect(mockPost).not.toHaveBeenCalled();
    });

    it('fails the escalation when the app was never installed', async () => {
      await expect(
        escalations.handleEscalation(escalationInput, assistantPhoneNumber),
      ).rejects.toThrow(/No Slack install found/);
      expect(slack.messages).toHaveLength(0);
    });
  });

  describe('manager reply to a transcript', () => {
    const REPLY = 'See you at 3';

    async function postTranscript() {
      await installApp();
      return notifier.sendMessage({
        recipient: TRANSCRIPT_CHANNEL,
        content: {
          message:
            '<b>📝 New Conversation Transcript</b>\n\n' +
            `<b>Guest Phone:</b> ${GUEST_PHONE}\n` +
            '<b>Mode:</b> AI\n\n<b>user:</b>\nWhat time is check-in?\n',
          parseMode: 'HTML',
        },
      });
    }

    async function replyAndGetConfirmation() {
      const transcriptTs = await postTranscript();
      await webhook.handleEvent(
        replyInThread(TRANSCRIPT_CHANNEL, transcriptTs, REPLY),
      );
      const confirmation = slack.inChannel(TRANSCRIPT_CHANNEL).at(-1)!;
      return { transcriptTs, confirmation };
    }

    it('posts a confirmation with buttons in the thread of the transcript', async () => {
      const { transcriptTs, confirmation } = await replyAndGetConfirmation();

      expect(confirmation.ts).not.toBe(transcriptTs);
      expect(confirmation.threadTs).toBe(transcriptTs);
      expect(slack.textOf(confirmation)).toContain(`Guest: ${GUEST_PHONE}`);
      expect(slack.textOf(confirmation)).toContain(REPLY);
      expect(slack.buttonsOf(confirmation).map((b) => b.data)).toEqual([
        MGR_CALLBACK.AI_SEND,
        MGR_CALLBACK.TAKE_CONTROL,
      ]);
      expect(sessionMock.sendManagerReplySmsForPhone).not.toHaveBeenCalled();
    });

    it('sends the message to the guest and updates the confirmation when the manager clicks', async () => {
      const { confirmation } = await replyAndGetConfirmation();

      await clickButton(
        TRANSCRIPT_CHANNEL,
        confirmation.ts,
        MGR_CALLBACK.AI_SEND,
      );

      expect(sessionMock.sendManagerReplySmsForPhone).toHaveBeenCalledTimes(1);
      expect(sessionMock.sendManagerReplySmsForPhone).toHaveBeenCalledWith(
        expect.objectContaining({ id: hotelId }),
        GUEST_PHONE,
        REPLY,
        { setDirect: false },
      );
      expect(confirmation.edits).toBe(1);
      expect(slack.textOf(confirmation)).toContain('Message sent');
      expect(slack.buttonsOf(confirmation)).toEqual([]);
      expect(kpiCount(KpiStat.SlackMessageReceived)).toBe(2);
    });

    it('takes control of the guest when the manager picks "Send & Take Control"', async () => {
      const { confirmation } = await replyAndGetConfirmation();

      await clickButton(
        TRANSCRIPT_CHANNEL,
        confirmation.ts,
        MGR_CALLBACK.TAKE_CONTROL,
      );

      expect(sessionMock.sendManagerReplySmsForPhone).toHaveBeenCalledWith(
        expect.objectContaining({ id: hotelId }),
        GUEST_PHONE,
        REPLY,
        { setDirect: true },
      );
      expect(slack.textOf(confirmation)).toContain('taken control');
    });

    it('tells the manager on the message when it could not be sent', async () => {
      const { confirmation } = await replyAndGetConfirmation();
      sessionMock.sendManagerReplySmsForPhone.mockRejectedValue(
        new Error('No active SMS session'),
      );

      await expect(
        clickButton(TRANSCRIPT_CHANNEL, confirmation.ts, MGR_CALLBACK.AI_SEND),
      ).rejects.toThrow('No active SMS session');

      expect(slack.textOf(confirmation)).toContain(
        'Failed to send: No active SMS session',
      );
    });

    it('posts nothing when the hotel has manager replies switched off', async () => {
      await ctx
        .knex('hotel_configurations')
        .where({ hotel_id: hotelId })
        .update({ enable_manager_barge_in: false });
      const transcriptTs = await postTranscript();

      await webhook.handleEvent(
        replyInThread(TRANSCRIPT_CHANNEL, transcriptTs, REPLY),
      );

      expect(slack.inChannel(TRANSCRIPT_CHANNEL)).toHaveLength(1);
    });
  });
});
