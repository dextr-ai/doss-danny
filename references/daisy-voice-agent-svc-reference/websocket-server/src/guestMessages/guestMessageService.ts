import { SessionType } from '../dtos/enum/SessionType';
import { BadRequestError } from '../errors/BadRequestError';
import { NoDataError } from '../errors/NoDataError';
import { isUuid } from '../guestLogs/queryValidation';
import { Hotel } from '../models/Hotel';
import { StatusUpdateType } from '../models/request/StatusUpdate';
import { Session } from '../models/Session';
import { SessionRepository } from '../repositories/SessionRepository';
import { hotelService } from '../services/hotel/hotelService';
import sessionService, {
  managerReplySmsText,
} from '../services/session/SessionService';
import {
  GUEST_MESSAGE_MAX_LENGTH,
  GuestMessageError,
  GuestMessagePreview,
  SentGuestMessage,
} from './contracts';

export interface SendGuestMessageInput {
  /** The token's hotel (req.user.hotel_id). */
  hotelId: string;
  conversationId: string;
  body: unknown;
  /** Raw `dry_run` query value. */
  dryRun: unknown;
}

export type SendGuestMessageResult =
  | { kind: 'preview'; data: GuestMessagePreview }
  | { kind: 'sent'; data: SentGuestMessage };

export interface GuestMessageServiceDeps {
  findSession: (id: string) => Promise<Session | null>;
  /** null when the hotel is gone. */
  findHotel: (
    id: string,
  ) => Promise<Pick<Hotel, 'id' | 'name' | 'sms_number'> | null>;
  /** The dashboard inbox's send: prefix, hotel SMS number, history; never switches the AI off. */
  sendReply: (
    hotelId: string,
    sessionId: string,
    body: string,
  ) => Promise<void>;
  now: () => Date;
}

/**
 * Sends a client's message to a guest in an open SMS conversation, the way a manager replies from
 * the dashboard's SMS inbox (same text, same number, Danny keeps answering). `dry_run` returns the
 * exact text without sending. Per-key rate limits and the request log live in the api-gateway.
 */
export class GuestMessageService {
  constructor(private readonly deps: GuestMessageServiceDeps) {}

  async send(input: SendGuestMessageInput): Promise<SendGuestMessageResult> {
    const text = parseText(input.body);
    const dryRun = parseDryRun(input.dryRun);
    const session = await this.openSmsSession(
      input.hotelId,
      input.conversationId,
    );
    const hotel = await this.deps.findHotel(input.hotelId);
    if (!hotel) {
      throw new GuestMessageError(404, 'not_found', 'Hotel not found');
    }
    if (!hotel.sms_number?.trim()) {
      throw new GuestMessageError(
        409,
        'sms_not_configured',
        'This hotel has no text-message number set up, so it cannot send texts yet',
      );
    }
    const outgoing = managerReplySmsText(hotel.name, text);

    if (dryRun) {
      return {
        kind: 'preview',
        data: {
          dry_run: true,
          conversation_id: session.id,
          channel: 'sms',
          text: outgoing,
        },
      };
    }

    try {
      await this.deps.sendReply(input.hotelId, session.id, text);
    } catch (error) {
      throw refusalFromInboxSend(error);
    }
    return {
      kind: 'sent',
      data: {
        conversation_id: session.id,
        channel: 'sms',
        text: outgoing,
        sent_at: this.deps.now().toISOString(),
      },
    };
  }

  /** The hotel's SMS session `conversationId`, open: else 404 / 422 / 409. */
  private async openSmsSession(
    hotelId: string,
    conversationId: string,
  ): Promise<Session> {
    const session = isUuid(conversationId)
      ? await this.deps.findSession(conversationId)
      : null;
    if (
      !session ||
      session.hotel_id !== hotelId ||
      session.session_type === SessionType.CALL
    ) {
      throw new GuestMessageError(404, 'not_found', 'Conversation not found');
    }
    if (session.session_type !== SessionType.SMS) {
      throw new GuestMessageError(
        422,
        'channel_not_supported',
        'Only text-message (SMS) conversations can be replied to through the API for now',
      );
    }
    if (session.session_status === StatusUpdateType.Ended) {
      throw new GuestMessageError(
        409,
        'conversation_closed',
        'This conversation has ended. A reply can only go to an open conversation',
      );
    }
    return session;
  }
}

/**
 * The inbox send re-checks the thread. Its refusals (the thread has no conversation row yet, or
 * ended in between) are the client's 404 / 409, not our 500; anything else (Twilio) stays an error.
 */
function refusalFromInboxSend(error: unknown): unknown {
  if (error instanceof NoDataError) {
    return new GuestMessageError(404, 'not_found', 'Conversation not found');
  }
  if (error instanceof BadRequestError) {
    return new GuestMessageError(
      409,
      'conversation_closed',
      'This conversation cannot take a reply right now',
    );
  }
  return error;
}

/**
 * @example parseText({ text: '  Your room is ready ' }) => 'Your room is ready'
 * @example parseText({ text: '' }) => throws 400
 */
export function parseText(body: unknown): string {
  const raw =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>).text
      : undefined;
  if (typeof raw !== 'string') {
    throw invalid('The body must be JSON with a "text" string');
  }
  const text = raw.trim();
  if (text === '') {
    throw invalid('"text" must not be empty');
  }
  if (text.length > GUEST_MESSAGE_MAX_LENGTH) {
    throw invalid(
      `"text" must be at most ${GUEST_MESSAGE_MAX_LENGTH} characters`,
    );
  }
  return text;
}

/**
 * @example parseDryRun(undefined) => false
 * @example parseDryRun('true') => true
 * @example parseDryRun('yes') => throws 400
 */
export function parseDryRun(value: unknown): boolean {
  if (value === undefined) return false;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw invalid('dry_run must be true or false');
}

function invalid(message: string): GuestMessageError {
  return new GuestMessageError(400, 'invalid_request', message);
}

export const guestMessageService = new GuestMessageService({
  findSession: (id) => new SessionRepository().findSessionById(id),
  findHotel: async (id) => {
    try {
      return (await hotelService.getHotelWithConfigurationsAndChannels(id))
        .hotel;
    } catch (error) {
      if (error instanceof NoDataError) return null;
      throw error;
    }
  },
  sendReply: (hotelId, sessionId, body) =>
    sessionService.sendSmsInboxManagerReply(hotelId, sessionId, body),
  now: () => new Date(),
});
