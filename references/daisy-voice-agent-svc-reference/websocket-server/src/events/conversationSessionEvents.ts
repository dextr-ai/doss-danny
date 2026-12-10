/**
 * Conversation → session activity (last_messaged_at, unread flags), and guest texts → guest memory.
 * SessionService and GuestMemoryService subscribe via conversationSessionEventHandlers; avoids
 * ConversationService importing them (circular dependency).
 */

import { EventEmitter } from 'events';
import { ConversationMessageRole } from '../dtos/enum/ConversationMessageRole';
import { SessionType } from '../dtos/enum/SessionType';
import logger from '../utils/logger';

export interface SessionAfterMessagingPayload {
  sessionId: string;
  messageRole: ConversationMessageRole;
  /** Bulk inserts: true if any message was USER (sets has_unread_messages). Omit for single-message semantics from messageRole. */
  hasUserMessageInBatch?: boolean;
}

/** Messages a guest sent by text, chat or email, after they are saved. */
export interface GuestTextedPayload {
  hotelId: string;
  sessionId: string;
  sessionType: SessionType;
  /** The guest's phone (SMS) or the channel's visitor id. */
  guestPhone: string;
  /** When the latest of them was sent. */
  at: Date;
  messages: string[];
}

class ConversationSessionEventEmitter extends EventEmitter {
  /** Awaits all listeners. Emit after the conversation DB transaction has committed (see ConversationService). */
  async emitSessionAfterMessaging(
    payload: SessionAfterMessagingPayload,
  ): Promise<void> {
    const listeners = this.listeners('session:afterMessaging') as Array<
      (p: SessionAfterMessagingPayload) => void | Promise<void>
    >;
    if (listeners.length === 0) {
      logger.warn(
        'emitSessionAfterMessaging: no listeners (initializeConversationSessionEventHandlers not run?)',
      );
    }
    for (const fn of listeners) {
      await Promise.resolve(fn(payload));
    }
  }

  onSessionAfterMessaging(
    handler: (data: SessionAfterMessagingPayload) => void | Promise<void>,
  ): void {
    this.on('session:afterMessaging', handler);
  }

  /** Awaits all listeners. Emit after the conversation DB transaction has committed. */
  async emitGuestTexted(payload: GuestTextedPayload): Promise<void> {
    const listeners = this.listeners('guest:texted') as Array<
      (p: GuestTextedPayload) => void | Promise<void>
    >;
    for (const fn of listeners) {
      await Promise.resolve(fn(payload));
    }
  }

  onGuestTexted(
    handler: (data: GuestTextedPayload) => void | Promise<void>,
  ): void {
    this.on('guest:texted', handler);
  }
}

export const conversationSessionEvents = new ConversationSessionEventEmitter();
