import { isAxiosError } from 'axios';
import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';
import config from '../../../config';
import { Reservation as ReservationDTO } from '../../../dtos/Reservation';
import { ConversationMessageRole } from '../../../dtos/enum/ConversationMessageRole';
import { SessionType } from '../../../dtos/enum/SessionType';
import { NoDataError } from '../../../errors/NoDataError';
import { VapiError } from '../../../errors/VapiError';
import { smsEvents } from '../../../events/smsEvents';
import { ConversationWithMessages as ConversationWithMessagesModel } from '../../../models/Conversation';
import { Hotel as HotelModel } from '../../../models/Hotel';
import { HotelConfiguration } from '../../../models/HotelConfiguration';
import { Session as SessionModel } from '../../../models/Session';
import {
  CallTransferRequest,
  CustomerSentiment,
  EndOfCallStatus,
  GuestIntent,
  MessageObject,
  MessageRole,
  VapiToolCall,
  VapiToolCallsMessage,
  VapiToolCallsRequest,
  VapiToolCallsResponse,
} from '../../../models/request/EndOfCallReport';
import {
  StatusUpdateObject,
  StatusUpdateType,
} from '../../../models/request/StatusUpdate';
import { VapiSessionCreatedPayload } from '../../../models/request/sessionCreated';
import { DiscountType } from '../../../types/discount';
import {
  CallForwardingConfiguration,
  CallForwardingNamedContact,
  CallForwardingTransferFallback,
  NAMED_CONTACT_TOOL_ARGUMENT,
  NAMED_STAFF_TRANSFER_TOOL_NAME,
} from '../../../types/hotelConfiguration';
import {
  convertToPhoneNumber,
  formatCurrencyAmount,
} from '../../../utils/helper';
import { createHttpClient } from '../../../utils/httpClient';
import { KpiStat, logKpi } from '../../../utils/kpiLogger';
import logger from '../../../utils/logger';
import { maskPhone } from '../../../utils/maskContact';
import { resolveOutboundSmsNumber } from '../../../utils/outboundSmsNumber';
import { appendSmsToSmsAgentTranscript } from '../../../utils/smsAgentUtils';
import { callForwardingHelper } from '../../callForwarding/callForwardingHelper';
import conversationService, {
  ConversationService,
} from '../../conversation/ConversationService';
import {
  discountService,
  DiscountService,
} from '../../discount/discountService';
import escalationService, {
  EscalationService,
} from '../../escalation/escalationService';
import { FollowupPaymentLinkService } from '../../followupPaymentLink/followupPaymentLinkService';
import {
  cleanName,
  VapiAssistantRequestResponse,
} from '../../guestMemory/guestMemory';
import {
  GuestMemoryService,
  guestMemoryService,
} from '../../guestMemory/guestMemoryService';
import { hotelService, HotelService } from '../../hotel/hotelService';
import {
  hotelConfigurationService,
  HotelConfigurationService,
} from '../../hotelConfiguration/hotelConfigurationService';
import { discountSMSTemplate } from '../../messaging/messageTemplates';
import {
  ChatServiceResolver,
  notificationFactory,
} from '../../notification/notificationFactory';
import { SMSNotificationService } from '../../notification/smsNotificationService';
import {
  NotificationPayload,
  NotificationSMSContent,
} from '../../notification/types';
import roomReservationService, {
  RoomReservationService,
} from '../../roomReservation/roomReservationService';
import sessionService, { SessionService } from '../../session/SessionService';
import {
  CallCompletionMessage,
  callCompletionTemplate,
} from '../constants/telegramTemplates/callCompletionTemplate';
import {
  persistCallRecordingToS3,
  resolveRecordingUrlFromVapiPayload,
} from '../recordingUpload';

dayjs.extend(utc);
dayjs.extend(timezone);
interface VapiWebhookServiceProps {
  assistantServerToken: string;
  conversationService: ConversationService;
  sessionService: SessionService;
  roomReservationService: RoomReservationService;
  escalationService: EscalationService;
  hotelService: HotelService;
  notificationFactory: ChatServiceResolver;
  smsService: SMSNotificationService;
  discountService: DiscountService;
  hotelConfigurationService: HotelConfigurationService;
  followupPaymentLinkService: FollowupPaymentLinkService;
  guestMemoryService?: Pick<
    GuestMemoryService,
    'answerAssistantRequest' | 'recordConversation'
  >;
}
/**
 * A hung call-control request has to fail well inside Vapi's 20-second tool
 * limit, or the agent never gets a tool result to act on.
 */
const VAPI_CONTROL_TIMEOUT_MS = 10_000;
const vapiHttpClient = createHttpClient('vapi', {
  headers: { 'Content-Type': 'application/json' },
  timeout: VAPI_CONTROL_TIMEOUT_MS,
});

/** Connection errors raised before any request reaches the server. */
const NEVER_SENT_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ERR_INVALID_URL',
]);

/**
 * Whether a failed call-control POST certainly started no transfer: Vapi
 * answered 4xx, or the connection was never made. After anything else (a
 * timeout, a dropped connection, a 5xx) Vapi may have accepted the command
 * and be transferring the call.
 */
function controlRequestCertainlyFailed(error: unknown): boolean {
  if (!isAxiosError(error)) return false;
  if (error.response) {
    return error.response.status >= 400 && error.response.status < 500;
  }
  return error.code !== undefined && NEVER_SENT_ERROR_CODES.has(error.code);
}

const CALLER_INTENT_OUTPUT_NAME = 'Caller Intent';
const CUSTOMER_SATISFACTION_OUTPUT_NAME = 'Customer Satisfaction';
const CUSTOMER_FRUSTRATION_SCORE_OUTPUT_NAME = 'Customer Frustration Score';
const AVAILABILITY_ENQUIRED_OUTPUT_NAME = 'Availability Enquired';
const PAYMENT_LINK_SENT_OUTPUT_NAME = 'Payment Link Sent';
const FOLLOWUP_AVAILABILITY_OUTPUT_NAME = 'Followup Availability';
const GUEST_NAME_OUTPUT_NAME = 'Guest Name';

/** The name the caller gave, from the "Guest Name" structured output (an object or a plain string). */
export function guestNameFromStructuredOutputs(
  structuredOutputs: Record<string, any> | undefined,
): { firstName: string | null; lastName: string | null } {
  const result = structuredOutputs
    ? Object.values(structuredOutputs).find(
        (output) => output?.name === GUEST_NAME_OUTPUT_NAME,
      )?.result
    : undefined;
  if (typeof result === 'string') {
    const whole = cleanName(result);
    if (!whole) return { firstName: null, lastName: null };
    const [first, ...rest] = whole.split(' ');
    return { firstName: first || null, lastName: rest.join(' ') || null };
  }
  if (result && typeof result === 'object') {
    return {
      firstName:
        typeof result.first_name === 'string' ? result.first_name : null,
      lastName: typeof result.last_name === 'string' ? result.last_name : null,
    };
  }
  return { firstName: null, lastName: null };
}

/**
 * Structured outputs expected on every call regardless of hotel config, used
 * to determine whether a hotel's full expected set is present; see
 * `expectedOutputNames` in `handleEndOfCallReport`.
 */
const UNIVERSAL_STRUCTURED_OUTPUT_NAMES = [
  CUSTOMER_SATISFACTION_OUTPUT_NAME,
  CUSTOMER_FRUSTRATION_SCORE_OUTPUT_NAME,
  CALLER_INTENT_OUTPUT_NAME,
];

/**
 * Structured outputs only enabled on a hotel's Vapi assistant when
 * `followup_payment_link_configuration.enabled` is set — see
 * `STRUCTURED_OUTPUT_REGISTRY` in vapiAssistantService.ts, which is the
 * source of truth for this gating and must stay in sync with this list.
 */
const FOLLOWUP_PAYMENT_LINK_STRUCTURED_OUTPUT_NAMES = [
  AVAILABILITY_ENQUIRED_OUTPUT_NAME,
  PAYMENT_LINK_SENT_OUTPUT_NAME,
  FOLLOWUP_AVAILABILITY_OUTPUT_NAME,
];

const MANAGER_ESCALATION_MESSAGE = 'You have an escalation call.';
// Spoken by the transfer assistant. It asks nothing: on Nov 6 a version that
// let the model talk said "please hold" to the manager and never connected.
const TRANSFER_ASSISTANT_FIRST_MESSAGE =
  'You have an escalation call from a guest. Connecting you now.';
// An unanswered transfer leaves the manager no record of the guest, so this
// offers a message (which reaches the hotel) rather than promising a callback.
const DEFAULT_TRANSFER_FALLBACK_MESSAGE =
  "I'm sorry, the manager couldn't pick up right now. I can take a message and pass it on so they can call you back. What would you like me to tell them?";

/**
 * Instructions for the Vapi transfer assistant that calls the manager while
 * the guest holds. Vapi always gives it `transferSuccessful` (connect the
 * guest) and `transferCancel` (send the guest back to Daisy's assistant).
 */
const TRANSFER_ASSISTANT_SYSTEM_PROMPT = [
  "You are on a phone call with a hotel's manager on duty. A guest is on hold and needs to speak with them. The manager already has the guest's details in a written message.",
  '- You are talking to the manager, never to the guest. Never say "please hold", "transferring" or "I\'ll connect you".',
  '- As soon as a live person speaks (for example "hello", "yes", "this is ..."), call transferSuccessful right away, without saying anything first. Calling it connects the guest.',
  "- If they ask what it's about before you call it, answer in one short sentence from the conversation so far, then call transferSuccessful.",
  "- Call transferCancel only if you reach voicemail, an answering machine, an automated message, a phone menu or a hold queue, or if the person clearly says they can't take the call right now.",
  '- Do not discuss anything else.',
].join('\n');

interface VapiTransferPlan {
  mode: 'warm-transfer-say-message' | 'warm-transfer-experimental';
  transferAssistant?: {
    firstMessage: string;
    firstMessageMode: 'assistant-speaks-first';
    maxDurationSeconds: number;
    silenceTimeoutSeconds: number;
    assistantHooksInheritEnabled: boolean;
    model: {
      provider: 'openai';
      model: string;
      messages: { role: 'system'; content: string }[];
    };
  };
  fallbackPlan?: { message: string; endCallEnabled: boolean };
}

/** Vapi takes the same destination fields on a live-call-control transfer as on a Transfer Call tool. */
interface VapiNumberTransferDestination {
  type: 'number';
  number: string;
  message: string;
  transferPlan: VapiTransferPlan;
}

/**
 * By default a `warm-transfer-say-message` transfer, which Vapi hands to
 * Twilio: if the manager doesn't answer, the guest's call ends. With the
 * hotel's `transfer_fallback` on, a `warm-transfer-experimental` transfer
 * (https://docs.vapi.ai/calls/assistant-based-warm-transfer): the guest holds
 * while a transfer assistant calls the manager, and a busy or unanswered
 * number, voicemail or a declined call brings the guest back to Daisy's
 * assistant, which says the fallback message and carries on.
 */
function buildVapiTransferDestination(
  phoneNumber: string,
  transferFallback: CallForwardingTransferFallback | null | undefined,
  contactFallbackMessage?: string | null,
): VapiNumberTransferDestination {
  if (transferFallback?.enabled !== true) {
    return {
      type: 'number',
      number: phoneNumber,
      message: MANAGER_ESCALATION_MESSAGE,
      transferPlan: {
        mode: 'warm-transfer-say-message',
      },
    };
  }

  return {
    type: 'number',
    number: phoneNumber,
    // Vapi says a destination's `message` to the guest, and the control
    // request's `content` already tells them they are being transferred.
    message: '',
    transferPlan: {
      mode: 'warm-transfer-experimental',
      // Vapi rolls a busy or unanswered call back to the fallback only when a
      // transfer assistant is configured.
      transferAssistant: {
        firstMessage: TRANSFER_ASSISTANT_FIRST_MESSAGE,
        firstMessageMode: 'assistant-speaks-first',
        maxDurationSeconds: 120,
        silenceTimeoutSeconds: 30,
        // Otherwise the manager's leg runs the hotel assistant's own hooks,
        // and an endCall in its silence hook would hang up on the guest too.
        assistantHooksInheritEnabled: false,
        model: {
          provider: 'openai',
          model: 'gpt-4o',
          messages: [
            { role: 'system', content: TRANSFER_ASSISTANT_SYSTEM_PROMPT },
          ],
        },
      },
      fallbackPlan: {
        message:
          (typeof contactFallbackMessage === 'string' &&
            contactFallbackMessage.trim()) ||
          (typeof transferFallback.message === 'string' &&
            transferFallback.message.trim()) ||
          DEFAULT_TRANSFER_FALLBACK_MESSAGE,
        // Vapi's default is true, which hangs up after the message.
        endCallEnabled: false,
      },
    },
  };
}

function isNamedStaffTransferTool(name: unknown): boolean {
  return (
    typeof name === 'string' &&
    (name === NAMED_STAFF_TRANSFER_TOOL_NAME ||
      name.startsWith(`${NAMED_STAFF_TRANSFER_TOOL_NAME}_`))
  );
}

/** The `staff_name` argument of a tool call, or null. Never throws. */
function readStaffNameArgument(
  args: VapiToolCall['function']['arguments'],
): string | null {
  let parsed: unknown = args;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return null;
    }
  }
  const value =
    parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)[NAMED_CONTACT_TOOL_ARGUMENT]
      : undefined;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** A requested name as the agent may repeat it: letters and spacing only, never more than a short name. */
function spokenStaffName(requestedName: string | null): string {
  const cleaned = (requestedName ?? '')
    .replace(/[^\p{L}' .-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim();
  return cleaned || 'the person they asked for';
}

/** Prefer VAPI artifact structuredOutputs "Caller Intent"; fall back to analysis.structuredData.intent. */
function resolveGuestIntentFromVapiPayload(
  structuredOutputs:
    | Record<string, { name?: string; result?: unknown }>
    | undefined,
  legacyIntent: GuestIntent[] | string | undefined,
): string {
  const callerIntentOutput = structuredOutputs
    ? Object.values(structuredOutputs).find(
        (output) => output?.name === CALLER_INTENT_OUTPUT_NAME,
      )
    : undefined;

  const result = callerIntentOutput?.result;
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const intents = Object.entries(result as Record<string, unknown>)
      .filter(
        ([key, value]) =>
          (value === true || value === 'true') &&
          (Object.values(GuestIntent) as string[]).includes(key),
      )
      .map(([key]) => key);
    return intents.join(',');
  }

  if (!legacyIntent) {
    return '';
  }
  if (Array.isArray(legacyIntent)) {
    return legacyIntent.join(',');
  }
  return legacyIntent;
}

export class VapiWebhookService {
  private assistantServerToken: string;
  private conversationService: ConversationService;
  private sessionService: SessionService;
  private roomReservationService: RoomReservationService;
  private escalationService: EscalationService;
  private hotelService: HotelService;
  private notificationFactory: ChatServiceResolver;
  private smsService: SMSNotificationService;
  private roleMap: Record<MessageRole, ConversationMessageRole>;
  private discountService: DiscountService;
  private hotelConfigurationService: HotelConfigurationService;
  private followupPaymentLinkService: FollowupPaymentLinkService;
  private guestMemory: Pick<
    GuestMemoryService,
    'answerAssistantRequest' | 'recordConversation'
  >;

  constructor({
    assistantServerToken,
    conversationService,
    sessionService,
    roomReservationService,
    escalationService,
    hotelService,
    notificationFactory,
    smsService,
    discountService,
    hotelConfigurationService,
    followupPaymentLinkService,
    guestMemoryService: guestMemory = guestMemoryService,
  }: VapiWebhookServiceProps) {
    if (!assistantServerToken) {
      throw new Error('VAPI_ASSISTANT_SERVER_TOKEN is required');
    }
    this.assistantServerToken = assistantServerToken;
    this.guestMemory = guestMemory;
    this.conversationService = conversationService;
    this.sessionService = sessionService;
    this.roomReservationService = roomReservationService;
    this.escalationService = escalationService;
    this.hotelService = hotelService;
    this.notificationFactory = notificationFactory;
    this.smsService = smsService;
    this.discountService = discountService;
    this.hotelConfigurationService = hotelConfigurationService;
    this.followupPaymentLinkService = followupPaymentLinkService;
    this.roleMap = {
      [MessageRole.User]: ConversationMessageRole.USER,
      [MessageRole.Bot]: ConversationMessageRole.AI,
      [MessageRole.System]: ConversationMessageRole.SYSTEM,
      [MessageRole.ToolCallResult]: ConversationMessageRole.TOOL_CALL_RESULT,
      [MessageRole.ToolCalls]: ConversationMessageRole.TOOL_CALLS,
    };
  }

  private getCallStatusType(status: string): StatusUpdateType {
    switch (status) {
      case 'in-progress':
        return StatusUpdateType.InProgress;
      case 'ended':
        return StatusUpdateType.Ended;
      default:
        logger.warn(`Unknown Vapi call status: ${status}`);
        return StatusUpdateType.InProgress;
    }
  }

  // Using the common utility function instead of a class method

  /**
   * Answers VAPI's `assistant-request`, sent at the start of a call to a phone number that asks
   * Daisy which assistant to use (guest memory). Throws on a bad signature or an unknown number,
   * so VAPI sends the call to the number's fallback destination.
   */
  public async handleAssistantRequest(
    payload: any,
    signature: string,
  ): Promise<VapiAssistantRequestResponse> {
    if (signature !== this.assistantServerToken) {
      throw new Error('Webhook Error: invalid signature');
    }
    return this.guestMemory.answerAssistantRequest(payload?.message ?? {});
  }

  /**
   * Handles incoming Vapi webhook events
   */
  public async handleWebhookEvent(
    payload: any,
    signature: string,
  ): Promise<VapiToolCallsResponse | undefined> {
    if (signature !== this.assistantServerToken) {
      logger.warn(`Invalid Vapi webhook signature: ${signature}`);
      return undefined;
    }

    try {
      const event = payload;
      return await this.processVapiEvent(event);
    } catch (error) {
      const err = error as Error;
      logger.error(`Vapi webhook processing failed: ${err.message}`);
      throw error;
    }
  }

  private getRole(msgRole: string): ConversationMessageRole {
    const role = this.roleMap[msgRole as MessageRole];
    if (role) return role;

    logger.warn(`Unknown Vapi message role: ${msgRole}`);
    return ConversationMessageRole.SYSTEM;
  }

  /**
   * Processes different types of Vapi events. Only `tool-calls` has a reply
   * of its own (the tool results); every other event returns undefined.
   */
  private async processVapiEvent(
    event: any,
  ): Promise<VapiToolCallsResponse | undefined> {
    logger.debug(`Processing Vapi event: ${JSON.stringify(event)}`);

    const eventType = event.message.type;
    logger.info(`Received Vapi event type: ${eventType}`);

    switch (eventType) {
      case 'status-update':
        await this.handleStatusUpdate(event);
        break;
      case 'transcript':
        await this.handleTranscript(event);
        break;
      case 'end-of-call-report':
        await this.handleEndOfCallReport(event);
        break;
      case 'transfer-destination-request':
        await this.handleTransferDestinationRequest(event);
        break;
      case 'session.created':
        await this.handleSessionCreated(event);
        break;
      case 'tool-calls':
        return this.handleToolCalls(event);
      default:
        logger.warn(`Unhandled Vapi event type: ${eventType}`);
    }
    return undefined;
  }

  /**
   * Handles session.created event.
   */
  private async handleSessionCreated(
    eventData: VapiSessionCreatedPayload,
  ): Promise<void> {
    const variableValues = eventData?.message?.assistant?.variableValues || {};
    const customerNumber = variableValues?.customer?.number || '';
    const assistantPhoneNumber = variableValues?.assistant_phone_number || '';
    const sessionType = variableValues?.session_type || '';
    const isChatSession = sessionType === SessionType.CHAT;

    logger.info('Vapi session.created event received', {
      session_type: sessionType,
      has_customer_number: !!customerNumber,
      has_assistant_phone: !!assistantPhoneNumber,
    });

    if (!customerNumber) {
      logger.info(
        'session.created: customer_number / customer.number not provided in variableValues, skipping session creation',
      );
      return;
    }
    if (!assistantPhoneNumber) {
      logger.info(
        'session.created: assistant_phone_number not provided in variableValues, skipping session creation',
      );
      return;
    }
    if (!isChatSession) {
      logger.info(
        `session.created: session_type is not CHAT (got: ${sessionType || ''}), skipping session creation`,
      );
      return;
    }

    const assistantPhone = convertToPhoneNumber(
      typeof assistantPhoneNumber === 'string'
        ? assistantPhoneNumber
        : String(assistantPhoneNumber),
    );
    if (!assistantPhone) {
      logger.info(
        'session.created: assistant_phone_number could not be normalized, skipping session creation',
      );
      return;
    }

    try {
      const { session, status } = await this.sessionService.createSession({
        caller_phone_number:
          typeof customerNumber === 'string'
            ? customerNumber
            : String(customerNumber),
        assistant_phone_number: assistantPhone,
        session_type: SessionType.CALL,
        session_status: StatusUpdateType.InProgress,
      });
      logger.info(`session.created: session created`, {
        sessionId: session.id,
        status,
      });
    } catch (error) {
      logger.error('session.created: failed to create session', {
        error,
        eventData,
      });
      throw error;
    }
  }

  /**
   * Handles a status update event
   */
  private async handleStatusUpdate(
    eventData: StatusUpdateObject,
  ): Promise<void> {
    const rawStatus = eventData?.message?.status;
    logger.info('Vapi status update received', {
      status: rawStatus,
      call_id: eventData?.message?.call?.id,
    });
    const status = this.getCallStatusType(rawStatus || '');
    const assistantPhoneNumber = eventData?.message?.phoneNumber?.number || '';

    try {
      const sessionData = {
        external_provider_id: eventData?.message?.call?.id || '',
        caller_phone_number: eventData?.message?.call?.customer?.number || '',
        assistant_phone_number: assistantPhoneNumber,
        session_status: status,
        session_type: SessionType.CALL,
      };
      await this.sessionService.upsertSessionData(sessionData);

      // Gate on the raw Vapi status, not getCallStatusType's return value:
      // that helper narrows every pre-answer status (queued, ringing) to
      // InProgress because a session is only ever alive-or-ended, which is
      // right for persistence but would emit call.started once per
      // pre-answer event instead of once per call.
      // Logged after the upsert because upsertSessionData throws for a
      // redelivered "ended" update, which should not double-count.
      if (rawStatus === StatusUpdateType.InProgress) {
        logKpi({
          stat: KpiStat.CallStarted,
          value: 1,
          contextName: 'VapiWebhookService.handleStatusUpdate',
          clientId: assistantPhoneNumber,
        });
      } else if (rawStatus === StatusUpdateType.Ended) {
        logKpi({
          stat: KpiStat.CallEnded,
          value: 1,
          contextName: 'VapiWebhookService.handleStatusUpdate',
          clientId: assistantPhoneNumber,
        });
      }
    } catch (error) {
      logger.error('Failed to process status update for session storage', {
        error,
      });
      throw error;
    }
  }

  /**
   * Handles a transcript event
   */
  private async handleTranscript(eventData: any): Promise<void> {
    logger.debug('Vapi transcript received', { eventData });

    const transcript = eventData?.message?.transcript;
    const role = eventData?.message?.role;

    if (transcript) {
      logger.debug(`Vapi live transcript`, { role, transcript });
    }
  }

  /**
   * Handles a completed call event
   */
  private async handleEndOfCallReport(
    eventData: EndOfCallStatus,
  ): Promise<void> {
    try {
      const eventMessage = eventData?.message;
      const messagesRaw = eventMessage?.messages || [];
      logger.info('Vapi end of call report received', {
        call_id: eventMessage?.call?.id,
        message_count: messagesRaw.length,
        cost: eventMessage?.cost,
        phone_suffix: eventMessage?.customer?.number?.slice(-4),
      });
      const phone_number = convertToPhoneNumber(
        eventMessage?.customer?.number || '',
      );
      const call_session_id = eventMessage?.call?.id || '';
      const call_metadata = eventMessage?.call || undefined;
      const cost_details = eventMessage?.costBreakdown || undefined;
      const started_at = eventMessage?.startedAt
        ? new Date(eventMessage.startedAt)
        : messagesRaw.length > 0
          ? new Date(messagesRaw[0].time)
          : new Date();
      const ended_at = eventMessage?.endedAt
        ? new Date(eventMessage.endedAt)
        : messagesRaw.length > 1
          ? new Date(
              messagesRaw[messagesRaw.length - 1].endTime ||
                messagesRaw[messagesRaw.length - 1].time,
            )
          : started_at;
      const cost = eventMessage?.cost || 0;
      const vapiRecordingUrl = resolveRecordingUrlFromVapiPayload(eventMessage);
      const summary = eventMessage?.analysis?.summary;
      const structuredOutputs = eventMessage?.artifact?.structuredOutputs as
        | Record<string, any>
        | undefined;
      const rawSatisfactionScore = structuredOutputs
        ? Object.values(structuredOutputs).find(
            (output) => output?.name === CUSTOMER_SATISFACTION_OUTPUT_NAME,
          )?.result
        : undefined;
      const guest_satisfaction_score: number | undefined =
        typeof rawSatisfactionScore === 'number'
          ? rawSatisfactionScore
          : undefined;
      const rawSentiment = structuredOutputs
        ? Object.values(structuredOutputs).find(
            (output) => output?.name === 'Customer Sentiment',
          )?.result
        : undefined;
      const customerSentiment: CustomerSentiment =
        Object.values(CustomerSentiment).find((s) => s === rawSentiment) ??
        CustomerSentiment.UNKNOWN;

      const rawFrustrationScore = structuredOutputs
        ? Object.values(structuredOutputs).find(
            (output) => output?.name === CUSTOMER_FRUSTRATION_SCORE_OUTPUT_NAME,
          )?.result
        : undefined;
      const scoreValue =
        typeof rawFrustrationScore === 'string' &&
        rawFrustrationScore.trim() !== ''
          ? Number(rawFrustrationScore)
          : rawFrustrationScore;
      const parsedFrustrationScore =
        typeof scoreValue === 'number' && !isNaN(scoreValue)
          ? scoreValue
          : undefined;
      const customerFrustrationScore: number | undefined =
        parsedFrustrationScore !== undefined &&
        parsedFrustrationScore >= 1 &&
        parsedFrustrationScore <= 10
          ? parsedFrustrationScore
          : undefined;

      const rawAvailabilityEnquired = structuredOutputs
        ? Object.values(structuredOutputs).find(
            (output) => output?.name === AVAILABILITY_ENQUIRED_OUTPUT_NAME,
          )?.result
        : undefined;
      const availabilityEnquired: boolean =
        rawAvailabilityEnquired === true || rawAvailabilityEnquired === 'true';

      const rawPaymentLinkSent = structuredOutputs
        ? Object.values(structuredOutputs).find(
            (output) => output?.name === PAYMENT_LINK_SENT_OUTPUT_NAME,
          )?.result
        : undefined;
      const paymentLinkSent: boolean =
        rawPaymentLinkSent === true || rawPaymentLinkSent === 'true';

      const rawFollowupAvailability = structuredOutputs
        ? Object.values(structuredOutputs).find(
            (output) => output?.name === FOLLOWUP_AVAILABILITY_OUTPUT_NAME,
          )?.result
        : undefined;
      const followupAvailability =
        rawFollowupAvailability &&
        typeof rawFollowupAvailability === 'object' &&
        typeof (rawFollowupAvailability as Record<string, unknown>).check_in ===
          'string' &&
        typeof (rawFollowupAvailability as Record<string, unknown>)
          .check_out === 'string' &&
        typeof (rawFollowupAvailability as Record<string, unknown>)
          .num_adults === 'number'
          ? {
              check_in: (rawFollowupAvailability as Record<string, unknown>)
                .check_in as string,
              check_out: (rawFollowupAvailability as Record<string, unknown>)
                .check_out as string,
              num_adults: (rawFollowupAvailability as Record<string, unknown>)
                .num_adults as number,
              num_children: (typeof (
                rawFollowupAvailability as Record<string, unknown>
              ).num_children === 'number'
                ? (rawFollowupAvailability as Record<string, unknown>)
                    .num_children
                : 0) as number,
              num_pets: (typeof (
                rawFollowupAvailability as Record<string, unknown>
              ).num_pets === 'number'
                ? (rawFollowupAvailability as Record<string, unknown>).num_pets
                : 0) as number,
            }
          : undefined;

      // A named output can be present with no result (e.g. call ended before
      // extraction ran) — that's routine call-to-call variation, not config
      // drift. Check for the name itself so *_Present only stops firing when
      // Vapi's assistant config for this hotel no longer defines the output.
      const hasStructuredOutput = (name: string): boolean =>
        structuredOutputs
          ? Object.values(structuredOutputs).some(
              (output) => output?.name === name,
            )
          : false;
      const guest_intent = resolveGuestIntentFromVapiPayload(
        structuredOutputs,
        eventMessage?.analysis?.structuredData?.intent,
      );

      const messages = messagesRaw?.map((msg: MessageObject) => ({
        role: this.getRole(msg.role),
        message: msg.message,
        tool_calls: msg.toolCalls,
        tool_call_name: msg.name,
        tool_call_results: msg.result,
        timestamp: msg.time ? new Date(msg.time) : new Date(),
      }));

      const session =
        await this.sessionService.getSessionByExternalProviderId(
          call_session_id,
        );
      if (!session) {
        logger.warn(
          `Session not found for external provider id: ${call_session_id}`,
        );
        return;
      }

      const hotel = await this.hotelService.getHotelByAssistantPhoneNumber(
        session.assistant_phone_number,
      );
      if (!hotel) {
        const errorMessage = `Error while processing end of call report: Hotel is not configured for phone number ${session.assistant_phone_number}`;
        logger.error(errorMessage);
        throw new NoDataError(errorMessage);
      }

      // Fetched with a local fallback rather than letting a lookup failure
      // propagate: this result only gates a KPI check and later SMS/discount
      // logic below, none of which should block persisting the call
      // recording, conversation, and session metadata further down.
      let hotelConfiguration: HotelConfiguration | null = null;
      try {
        hotelConfiguration =
          await this.hotelConfigurationService.getHotelConfigurationByHotelId(
            hotel.id,
          );
      } catch (err) {
        logger.error(
          'Failed to fetch hotel configuration for end-of-call-report; continuing without it',
          { hotelId: hotel.id, err },
        );
      }

      // Vapi's structured-output config can be edited per-hotel independently
      // of this code; if an output is removed there, the corresponding flag
      // silently defaults to false/null instead of erroring. Log one
      // presence check across the outputs actually expected for this hotel
      // (universal ones plus followup-payment-link ones, only when that
      // feature is enabled) so a config change shows up as this metric
      // going false, instead of a zeroed digest count noticed days later.
      const expectedOutputNames = hotelConfiguration
        ?.followup_payment_link_configuration?.enabled
        ? [
            ...UNIVERSAL_STRUCTURED_OUTPUT_NAMES,
            ...FOLLOWUP_PAYMENT_LINK_STRUCTURED_OUTPUT_NAMES,
          ]
        : UNIVERSAL_STRUCTURED_OUTPUT_NAMES;
      logKpi({
        stat: KpiStat.VapiStructuredOutputsAllPresent,
        value: expectedOutputNames.every(hasStructuredOutput) ? 1 : 0,
        contextName: 'VapiWebhookService.handleEndOfCallReport',
        clientId: hotel.assistant_phone_number,
      });
      if (guest_intent.trim() === '') {
        logKpi({
          stat: KpiStat.VapiGuestIntentUnresolved,
          value: 1,
          contextName: 'VapiWebhookService.handleEndOfCallReport',
          clientId: hotel.assistant_phone_number,
        });
      }

      let recording_url: string | undefined;
      if (vapiRecordingUrl) {
        try {
          recording_url = await persistCallRecordingToS3(
            vapiRecordingUrl,
            hotel.id,
            session.id,
            call_session_id,
          );
        } catch (err) {
          // Private/HIPAA webhook URLs are not playable anonymously; still
          // persist the URL for audit and rely on authenticated re-download later.
          logger.error('S3 recording upload failed, falling back to VAPI URL', {
            sessionId: session.id,
            callId: call_session_id,
            err,
          });
          recording_url = vapiRecordingUrl;
          logKpi({
            stat: KpiStat.VapiRecordingS3UploadFailed,
            value: 1,
            contextName: 'VapiWebhookService.handleEndOfCallReport',
            clientId: hotel.assistant_phone_number,
            contextId: session.id,
          });
        }
      } else {
        logKpi({
          stat: KpiStat.VapiRecordingUrlMissing,
          value: 1,
          contextName: 'VapiWebhookService.handleEndOfCallReport',
          clientId: hotel.assistant_phone_number,
          contextId: session.id,
        });
      }

      // Prepare conversation object (excluding id, created_at, updated_at)
      const conversation: Omit<
        ConversationWithMessagesModel,
        'id' | 'created_at' | 'updated_at'
      > = {
        phone_number: convertToPhoneNumber(phone_number || '') || '',
        hotel_id: hotel.id,
        started_at,
        ended_at,
        cost,
        recording_url,
        summary,
        messages,
        metadata: call_metadata,
        cost_details,
        intent: guest_intent,
        conversation_session_id: session.id,
      };

      // Insert conversation and messages
      await this.conversationService.createConversationWithMessages(
        conversation,
      );
      logger.info(
        'Conversation and messages inserted from VAPI end-of-call-report',
      );

      const guestName = guestNameFromStructuredOutputs(structuredOutputs);
      this.guestMemory
        .recordConversation({
          hotelId: hotel.id,
          guestPhone: phone_number,
          channel: 'CALL',
          at: ended_at,
          summary,
          sessionId: session.id,
          firstName: guestName.firstName,
          lastName: guestName.lastName,
        })
        .catch((err) =>
          logger.error('Guest memory: saving the call failed', {
            hotelId: hotel.id,
            error: err instanceof Error ? err.message : String(err),
          }),
        );

      const endedReason = eventMessage?.endedReason;
      await this.sessionService.updateSessionMetadata(session.id, {
        availability_enquired: availabilityEnquired,
        payment_link_sent: paymentLinkSent,
        customer_satisfaction_score: guest_satisfaction_score ?? null,
        customer_frustration_score: customerFrustrationScore ?? null,
        call_forwarded: endedReason === 'assistant-forwarded-call',
      });

      if (summary && hotelConfiguration?.sms_agent_enabled) {
        try {
          const { session: smsSession } =
            await this.sessionService.createSession({
              caller_phone_number: phone_number || '',
              assistant_phone_number: session.assistant_phone_number,
              session_type: SessionType.SMS,
              session_status: StatusUpdateType.InProgress,
            });

          await this.conversationService.createConversationMessages(
            smsSession.id,
            phone_number || '',
            [
              {
                role: ConversationMessageRole.AI,
                message: summary,
                timestamp: new Date(),
              },
            ],
            session.assistant_phone_number,
            SessionType.SMS,
            hotel.id,
            false,
          );
          logger.info(
            `SMS session created and conversation summary inserted: smsSessionId=${smsSession.id}`,
          );

          await appendSmsToSmsAgentTranscript(hotel.id, {
            customer_phone_number: phone_number || '',
            assistant_phone_number: session.assistant_phone_number,
            assistant_sms_number: hotel.sms_number,
            sms_body: summary,
          });
        } catch (error) {
          logger.error(
            `Failed to create SMS session or insert conversation summary: ${error}`,
          );
        }

        await this.handleNegativeSentimentFollowup(
          customerSentiment,
          hotelConfiguration,
          phone_number || '',
          hotel,
          session,
        );
      }

      const recordingProxyLink =
        config.PUBLIC_URL +
        '/sessions/' +
        session.id +
        '/conversations/recording';
      // Trigger telegram message after call completion
      const escalations =
        await this.escalationService.getEscalationsBySessionId(session.id);
      const message: CallCompletionMessage = {
        phoneNumber: conversation.phone_number,
        callStartTime: conversation.started_at,
        callEndTime: conversation.ended_at,
        callbackRequest: escalations.map((e) => e.message),
        summary: conversation.summary,
        recordingLink: recordingProxyLink,
        bookingDetails: [],
      };

      let reservations: ReservationDTO[] = [];

      try {
        reservations =
          await this.roomReservationService.getReservationDetailsBySessionId(
            session.id,
          );

        // Filter multi-room reservations: they share the same booking ID prefix (before the underscore)
        // Format: <common-booking-id>_<suffix>
        const multiRoomReservationsMap = new Map<string, ReservationDTO[]>();
        const singleRoomReservations: ReservationDTO[] = [];

        for (const reservation of reservations) {
          const bookingId = reservation.booking_id;
          const underscoreIndex = bookingId.lastIndexOf('_');

          if (underscoreIndex > 0) {
            const prefix = bookingId.substring(0, underscoreIndex);

            // Group by common prefix, regardless of suffix
            if (!multiRoomReservationsMap.has(prefix)) {
              multiRoomReservationsMap.set(prefix, []);
            }
            multiRoomReservationsMap.get(prefix)!.push(reservation);
          } else {
            singleRoomReservations.push(reservation);
          }
        }

        // Process multi-room reservations (groups with more than 1 reservation)
        const multiRoomGroups = Array.from(
          multiRoomReservationsMap.values(),
        ).filter((group) => group.length > 1);

        if (multiRoomGroups?.length > 0) {
          for (const multiRoomReservation of multiRoomGroups) {
            if (multiRoomReservation?.length == 0) continue;

            const firstReservation = multiRoomReservation[0];
            let numAdults = 0;
            let numChildren = 0;
            let numPets = 0;
            let rateTotal = 0;
            let booking_ids = '';
            let external_ids = '';
            let external_public_ids = '';
            let advance = 0;
            for (const reservation of multiRoomReservation) {
              numAdults += reservation.num_adults;
              numChildren += reservation.num_children;
              numPets += reservation.num_pets ?? 0;
              rateTotal +=
                (reservation.quote?.base_rate ?? 0) +
                (reservation.quote?.taxes ?? 0) +
                (reservation.quote?.fees ?? 0);
              booking_ids += reservation.booking_id + ',';
              if (reservation.external_id) {
                external_ids += reservation.external_id + ',';
              }
              if (reservation.external_public_id) {
                external_public_ids += reservation.external_public_id + ',';
              }
              advance += reservation.quote?.amount_charged ?? 0;
            }
            message.bookingDetails!.push({
              id: booking_ids,
              external_id: external_ids,
              external_public_id: external_public_ids,
              guestFirstName: firstReservation.customer?.first_name,
              guestLastName: firstReservation.customer?.last_name,
              noOfAdults: numAdults,
              noOfChildren: numChildren,
              noOfPets: numPets,
              startDate: new Date(firstReservation.check_in),
              endDate: new Date(firstReservation.check_out),
              rateTotal: rateTotal,
              advance: advance,
              paymentStatus: firstReservation.payment_status,
              currency: hotel.currency,
            });
          }
        }
        if (singleRoomReservations?.length > 0) {
          for (const reservationDetails of singleRoomReservations) {
            message.bookingDetails!.push({
              id: reservationDetails.booking_id,
              external_id: reservationDetails.external_id,
              external_public_id: reservationDetails.external_public_id,
              guestFirstName: reservationDetails.customer?.first_name,
              guestLastName: reservationDetails.customer?.last_name,
              noOfAdults: reservationDetails.num_adults,
              noOfChildren: reservationDetails.num_children,
              noOfPets: reservationDetails.num_pets ?? 0,
              startDate: new Date(reservationDetails.check_in),
              endDate: new Date(reservationDetails.check_out),
              rateTotal:
                (reservationDetails.quote?.base_rate ?? 0) +
                (reservationDetails.quote?.taxes ?? 0) +
                (reservationDetails.quote?.fees ?? 0),
              advance: reservationDetails.quote?.amount_charged ?? 0,
              paymentStatus: reservationDetails.payment_status,
              currency: hotel.currency,
            });
          }
        }
      } catch (error) {
        if (error instanceof NoDataError) {
          logger.warn(
            `handleEndOfCallReport:: No reservation found for session id: ${session.id}. Error: ${JSON.stringify(error)}`,
          );
        } else {
          logger.error(
            `handleEndOfCallReport:: Error occurred while getting reservation details for session id: ${session.id}. Error: ${JSON.stringify(error)}`,
          );
          throw error;
        }
      }
      logger.info(
        `handleEndOfCallReport:: Reservation details: ${JSON.stringify(reservations)}`,
      );

      const htmlMessage = callCompletionTemplate(message);
      try {
        // Create payload for the chat notification
        const notificationPayload: NotificationPayload = {
          recipient: hotel.telegram_alerts_group_id,
          content: {
            message: htmlMessage,
            parseMode: 'HTML',
          },
        };

        await this.notificationFactory
          .getChatService(hotel.notification_type)
          .sendMessage(notificationPayload);
        logger.info(
          `Telegram notification message sent successfully: sessionId=${session.id}`,
        );
      } catch (error) {
        logger.error(
          `Failed to send notification message: sessionId=${session.id}, error=${error}`,
        );
      }

      if (session.session_type === SessionType.CALL) {
        try {
          if (
            guest_intent
              .split(',')
              .map((intent) => intent.trim())
              .includes(GuestIntent.UNSUCCESSFUL_RESERVATION_DUE_TO_PRICE)
          ) {
            // Send a discount SMS only if the customer has not dealt with a reservation in the session
            if (!reservations || reservations.length == 0) {
              logger.info(
                `handleEndOfCallReport:: No reservation found for session id. Proceeding to send discount SMS: ${session.id}`,
              );
              await this.handleDiscount(guest_intent, session, hotel, message);
            }
          }
        } catch (error) {
          logger.error(
            `handleEndOfCallReport:: Failed to send discount SMS for session id: ${session.id}, error=${error}`,
          );
        }

        if (
          availabilityEnquired &&
          !paymentLinkSent &&
          (!reservations || reservations.length === 0) &&
          followupAvailability
        ) {
          try {
            await this.followupPaymentLinkService.handleFollowupPaymentLink({
              hotel,
              hotelConfiguration,
              session,
              phoneNumber: phone_number || '',
              followupAvailability,
            });
          } catch (error) {
            logger.error(
              `handleEndOfCallReport:: Followup payment link failed for session id: ${session.id}, error=${error}`,
            );
          }
        }
      }
    } catch (error) {
      logger.error(
        'Failed to process end-of-call-report for conversation storage',
        JSON.stringify(error),
      );
      throw error;
    }
  }

  public async handleTransferDestinationRequest(
    event: CallTransferRequest,
  ): Promise<void> {
    try {
      logger.info(
        `handleTransferDestinationRequest:: Relevant event data: ${JSON.stringify(event.message)}`,
      );

      // Extract control URL from the call monitor
      const controlUrl = event?.message?.call?.monitor?.controlUrl;

      if (!controlUrl) {
        return;
      }

      const assistantPhoneNumber = convertToPhoneNumber(
        event?.message?.phoneNumber?.number,
      );
      if (!assistantPhoneNumber) {
        throw new VapiError(
          'handleTransferDestinationRequest: Assistant phone number not found',
        );
      }

      const hotel =
        await this.hotelService.getHotelByAssistantPhoneNumber(
          assistantPhoneNumber,
        );
      if (!hotel) {
        throw new VapiError(
          'handleTransferDestinationRequest: Hotel not found for assistant phone number',
        );
      }

      const hotelTimezone = hotel.timezone;
      const callForwardingConfig = await this.getCallForwardingConfiguration(
        hotel.id,
      );
      const forwardingNumber = this.resolveTransferNumber(
        callForwardingConfig,
        hotelTimezone,
        assistantPhoneNumber,
      );

      const destination = buildVapiTransferDestination(
        forwardingNumber,
        callForwardingConfig?.transfer_fallback,
      );

      logger.info(
        `handleTransferDestinationRequest:: Transferring to ${destination.number} (timezone: ${hotelTimezone}, mode: ${destination.transferPlan.mode})`,
      );

      await vapiHttpClient.post(`${controlUrl}/control`, {
        type: 'transfer',
        destination: destination,
        content: 'Transferring your call now.',
      });

      logKpi({
        stat: KpiStat.CallTransferred,
        value: 1,
        contextName: 'VapiWebhookService.handleTransferDestinationRequest',
        clientId: assistantPhoneNumber,
      });

      logger.info(`Transfer executed successfully to ${destination.number}`);
    } catch (error) {
      logger.error(
        `handleTransferDestinationRequest:: Transfer error: ${JSON.stringify(error)}`,
      );
    }
  }

  /**
   * Answers Vapi's `tool-calls` for the {@link NAMED_STAFF_TRANSFER_TOOL_NAME}
   * Function tool. Undefined when no call in the message is to that tool, so
   * the reply stays `{ received: true }` as for every other event.
   */
  public async handleToolCalls(
    event: VapiToolCallsRequest,
  ): Promise<VapiToolCallsResponse | undefined> {
    const message = event?.message;
    const toolCalls = (
      Array.isArray(message?.toolCallList)
        ? message.toolCallList
        : Array.isArray(message?.toolWithToolCallList)
          ? message.toolWithToolCallList.map((item) => item?.toolCall)
          : []
    ).filter(
      (toolCall): toolCall is VapiToolCall =>
        typeof toolCall?.id === 'string' &&
        isNamedStaffTransferTool(toolCall.function?.name),
    );
    if (toolCalls.length === 0) {
      return undefined;
    }

    // One call can only be transferred once: only the first request is made.
    const [first, ...rest] = toolCalls;
    return {
      results: [
        {
          name: first.function.name,
          toolCallId: first.id,
          result: await this.transferToNamedStaff(message, first),
        },
        ...rest.map((toolCall) => ({
          name: toolCall.function.name,
          toolCallId: toolCall.id,
          result:
            'Not done: only one transfer can be made at a time. Use the result of the other transfer.',
        })),
      ],
    };
  }

  /**
   * Transfers the call to the enabled named contact the agent asked for, with
   * the hotel's usual transfer mode and fallback, and returns the tool result.
   * Never throws: whenever the call isn't transferred, the result tells the
   * agent to take a message instead.
   */
  private async transferToNamedStaff(
    message: VapiToolCallsMessage | undefined,
    toolCall: VapiToolCall,
  ): Promise<string> {
    const contextName = 'VapiWebhookService.transferToNamedStaff';
    const requestedName = readStaffNameArgument(toolCall.function.arguments);
    const callId = message?.call?.id;
    let assistantPhoneNumber: string | undefined;
    let contact: CallForwardingNamedContact | null = null;
    const takeMessage = (): string =>
      `The call was not transferred: couldn't connect to ${spokenStaffName(contact?.name ?? requestedName)}. Don't try to transfer again. Take a message for a callback instead.`;
    // The caller may be on their way to the person already, so the agent must not announce a failure.
    const unconfirmed = (): string =>
      `The transfer to ${spokenStaffName(contact?.name ?? requestedName)} was requested, but it isn't confirmed. Say only "One moment, please." If the caller is still with you after that and speaks again, the transfer didn't go through: tell them you couldn't connect them, and take a message for a callback. Don't try to transfer again.`;
    const refuse = (reason: string): string => {
      logger.warn(
        `transferToNamedStaff:: Not transferring call ${callId} to ${JSON.stringify(requestedName?.slice(0, 60) ?? null)}: ${reason}`,
      );
      logKpi({
        stat: KpiStat.CallNamedContactTransferRefused,
        value: 1,
        contextName,
        clientId: assistantPhoneNumber,
      });
      return takeMessage();
    };

    try {
      if (!requestedName) {
        return refuse(`no ${NAMED_CONTACT_TOOL_ARGUMENT}`);
      }
      const controlUrl = message?.call?.monitor?.controlUrl;
      if (!controlUrl) {
        return refuse('no control URL on the call');
      }
      assistantPhoneNumber = convertToPhoneNumber(message?.phoneNumber?.number);
      if (!assistantPhoneNumber) {
        return refuse('no assistant phone number');
      }
      const hotel =
        await this.hotelService.getHotelByAssistantPhoneNumber(
          assistantPhoneNumber,
        );
      if (!hotel) {
        return refuse('no hotel for the assistant phone number');
      }

      const callForwardingConfig = await this.getCallForwardingConfiguration(
        hotel.id,
      );
      contact = callForwardingHelper.findNamedContact(
        callForwardingConfig,
        requestedName,
      );
      if (!contact) {
        return refuse('no single enabled named contact with that key or name');
      }

      const destination = buildVapiTransferDestination(
        contact.phone_number.trim(),
        callForwardingConfig?.transfer_fallback,
        contact.fallback_message,
      );
      logger.info(
        `transferToNamedStaff:: Transferring call ${callId} to named contact "${contact.key}" at ${maskPhone(destination.number)} (mode: ${destination.transferPlan.mode})`,
      );

      try {
        await vapiHttpClient.post(`${controlUrl}/control`, {
          type: 'transfer',
          destination,
          content: 'Transferring your call now.',
        });
      } catch (error) {
        if (controlRequestCertainlyFailed(error)) {
          throw error;
        }
        logger.warn(
          `transferToNamedStaff:: Transfer of call ${callId} to named contact "${contact.key}" is unconfirmed: ${error instanceof Error ? error.message : JSON.stringify(error)}`,
        );
        logKpi({
          stat: KpiStat.CallNamedContactTransferUnconfirmed,
          value: 1,
          contextName,
          clientId: assistantPhoneNumber,
          contextId: contact.key,
        });
        return unconfirmed();
      }

      logKpi({
        stat: KpiStat.CallTransferred,
        value: 1,
        contextName,
        clientId: assistantPhoneNumber,
      });
      logKpi({
        stat: KpiStat.CallTransferredNamedContact,
        value: 1,
        contextName,
        clientId: assistantPhoneNumber,
        contextId: contact.key,
      });
      return `Transferring the caller to ${spokenStaffName(contact.name)} now.`;
    } catch (error) {
      logger.error(
        `transferToNamedStaff:: Transfer of call ${callId} failed: ${error instanceof Error ? error.message : JSON.stringify(error)}`,
      );
      logKpi({
        stat: KpiStat.CallNamedContactTransferFailed,
        value: 1,
        contextName,
        clientId: assistantPhoneNumber,
      });
      return takeMessage();
    }
  }

  /**
   * Resolves the transfer number using the DB-driven rule engine.
   * Falls back to the legacy env-based config if no DB config is available.
   */
  private resolveTransferNumber(
    callForwardingConfig: CallForwardingConfiguration | null,
    hotelTimezone: string,
    assistantPhoneNumber: string,
  ): string {
    const resolvedNumber = callForwardingHelper.resolveForwardingNumber(
      callForwardingConfig,
      hotelTimezone,
    );
    if (resolvedNumber) {
      return resolvedNumber;
    }

    // Fallback to legacy env-based config
    logger.info(
      `resolveTransferNumber:: Falling back to legacy env config for ${assistantPhoneNumber}`,
    );
    const multiplePhoneNumberConfig = config.HOTEL_MULTIPLE_PHONE_NUMBER_CONFIG;
    const hotelMultiplePhoneNumberConfig =
      multiplePhoneNumberConfig[assistantPhoneNumber];
    if (!hotelMultiplePhoneNumberConfig) {
      throw new VapiError(
        'resolveTransferNumber: No call forwarding configuration found (DB or env)',
      );
    }

    const primaryNumber = hotelMultiplePhoneNumberConfig.primaryNumber;
    const secondaryNumber = hotelMultiplePhoneNumberConfig.secondaryNumber;
    const businessHourStart =
      Number(hotelMultiplePhoneNumberConfig.businessHourStart) || 8;
    const businessHourEnd =
      Number(hotelMultiplePhoneNumberConfig.businessHourEnd) || 20;
    if (!primaryNumber || !secondaryNumber) {
      throw new VapiError(
        'resolveTransferNumber: Primary or secondary number not found in env config',
      );
    }

    const now = dayjs().tz(hotelTimezone);
    const dayOfWeek = now.day();
    const hourOfDay = now.hour();
    const isBusinessHours =
      dayOfWeek >= 1 &&
      dayOfWeek <= 6 &&
      hourOfDay >= businessHourStart &&
      hourOfDay < businessHourEnd;

    return isBusinessHours ? primaryNumber : secondaryNumber;
  }

  private async getCallForwardingConfiguration(
    hotelId: string,
  ): Promise<CallForwardingConfiguration | null> {
    const hotelConfig =
      await this.hotelConfigurationService.getHotelConfigurationByHotelId(
        hotelId,
      );
    return hotelConfig?.call_forwarding_configuration
      ? typeof hotelConfig.call_forwarding_configuration === 'string'
        ? JSON.parse(hotelConfig.call_forwarding_configuration)
        : hotelConfig.call_forwarding_configuration
      : null;
  }

  private async handleNegativeSentimentFollowup(
    customerSentiment: CustomerSentiment,
    hotelConfiguration: HotelConfiguration,
    phoneNumber: string,
    hotel: HotelModel,
    session: SessionModel,
  ): Promise<void> {
    if (
      customerSentiment !== CustomerSentiment.NEGATIVE ||
      !hotelConfiguration?.negative_sentiment_followup_enabled
    ) {
      return;
    }
    try {
      const message = `Hey, saw you just reached out. I can help right here with availability, pricing, or any questions. Or just reply CALL if you'd prefer a quick call with our team.`;
      const senderNumber = resolveOutboundSmsNumber(hotel, hotelConfiguration);
      const smsResult = await this.smsService.sendMessage({
        recipient: phoneNumber,
        content: {
          from: senderNumber,
          message: message,
          twilioConfiguration: hotelConfiguration?.twilio_configuration,
        },
      });
      if (smsResult) {
        smsEvents.emitSmsSent({
          sessionId: session.id,
          message: message,
          from: senderNumber,
          to: phoneNumber,
          callerPhoneNumber: phoneNumber,
          assistantPhoneNumber: session.assistant_phone_number,
          timestamp: new Date(),
          hotelSmsNumber: hotel.sms_number,
          smsAgentEnabled: hotelConfiguration?.sms_agent_enabled || false,
          hotelId: hotel.id,
        });
        logger.info(
          `handleNegativeSentimentFollowup:: SMS sent successfully: sessionId=${session.id}`,
        );
      }
    } catch (error) {
      logger.error(
        `handleNegativeSentimentFollowup:: Failed to send negative sentiment SMS: ${error}`,
      );
    }
  }

  private async handleDiscount(
    intent: string,
    session: SessionModel,
    hotel: HotelModel,
    message: CallCompletionMessage,
  ) {
    try {
      if (session.session_type !== SessionType.CALL) {
        return;
      }
      const guestIntent = intent.split(',').map((intent) => intent.trim());
      // If the guest intent is not unsucessful reservation, do not send discount SMS
      if (
        !guestIntent.includes(GuestIntent.UNSUCCESSFUL_RESERVATION_DUE_TO_PRICE)
      ) {
        return;
      }

      const hotelConfiguration =
        await this.hotelConfigurationService.getHotelConfigurationByHotelId(
          hotel.id,
        );
      const hotelDiscountSettings = hotelConfiguration?.discount_settings;
      if (!hotelDiscountSettings) {
        logger.info(
          `handleDiscount:: Hotel ${hotel.name} (${hotel.id}) has no discount settings, skipping`,
        );
        return;
      }

      const callerPhoneNumber =
        convertToPhoneNumber(session.caller_phone_number) || '';

      const existingDiscount =
        await this.discountService.getUnusedDiscountByPhoneNumberAndHotelId(
          callerPhoneNumber,
          hotel.id,
        );
      if (existingDiscount) {
        logger.info(
          `handleDiscount:: Discount already exists for phone number: ${callerPhoneNumber}`,
        );
        return;
      }

      const discountType = hotelDiscountSettings.discount_type;
      const discountValue = hotelDiscountSettings.discount_value;
      const expiryDays = hotelDiscountSettings.expiry_days;
      let note = null;
      if (discountType === DiscountType.PERCENTAGE) {
        note = `${discountValue}% Discount Applied. `;
      } else {
        note = `${formatCurrencyAmount(hotel.currency, discountValue)} Discount Applied. `;
      }
      note += hotelDiscountSettings.note;

      // create a discount for the hotel
      await this.discountService.createDiscount({
        phone_number: callerPhoneNumber,
        hotel_id: hotel.id,
        type: discountType,
        value: discountValue,
        expiry_days: expiryDays,
        note: note,
      });

      const senderNumber = resolveOutboundSmsNumber(hotel, hotelConfiguration);
      const smsNotificationPayload: NotificationPayload = {
        recipient: callerPhoneNumber,
        content: {
          from: senderNumber,
          message: discountSMSTemplate(
            hotel.name,
            hotel.internal_phone_number || senderNumber,
            discountType,
            discountValue,
            expiryDays,
            hotel.country,
            hotel.currency,
            hotelConfiguration?.sms_agent_enabled || false,
          ),
          twilioConfiguration: hotelConfiguration?.twilio_configuration,
        } as NotificationSMSContent,
      };
      const smsResult = await this.smsService.sendMessage(
        smsNotificationPayload,
      );
      if (smsResult) {
        smsEvents.emitSmsSent({
          sessionId: session.id,
          message: (smsNotificationPayload.content as NotificationSMSContent)
            .message,
          from: senderNumber,
          to: callerPhoneNumber,
          callerPhoneNumber: callerPhoneNumber,
          assistantPhoneNumber: hotel.assistant_phone_number,
          timestamp: new Date(),
          hotelSmsNumber: hotel.sms_number,
          smsAgentEnabled: hotelConfiguration?.sms_agent_enabled || false,
          hotelId: hotel.id,
        });
      }
      logger.info(
        `SMS notification message sent successfully: sessionId=${session.id}`,
      );
    } catch (error) {
      logger.error(
        `Failed to send notification message: sessionId=${session.id}, error=${error}`,
      );
    }
  }
}

// Create singleton instances of notification services and followup payment link service
const smsService = new SMSNotificationService();
const followupPaymentLinkService = new FollowupPaymentLinkService(
  roomReservationService,
  smsService,
);

// Create and export the singleton instance
export const vapiWebhookService = new VapiWebhookService({
  assistantServerToken: config.VAPI_ASSISTANT_SERVER_TOKEN,
  conversationService,
  sessionService,
  roomReservationService,
  escalationService,
  hotelService,
  notificationFactory,
  smsService,
  discountService,
  hotelConfigurationService,
  followupPaymentLinkService,
});
