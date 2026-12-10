import { guestMemoryService } from '../services/guestMemory/guestMemoryService';
import sessionService from '../services/session/SessionService';
import logger from '../utils/logger';
import {
  conversationSessionEvents,
  GuestTextedPayload,
  SessionAfterMessagingPayload,
} from './conversationSessionEvents';

async function handleSessionAfterMessaging(
  payload: SessionAfterMessagingPayload,
): Promise<void> {
  const extras =
    payload.hasUserMessageInBatch !== undefined
      ? { hasUserMessageInBatch: payload.hasUserMessageInBatch }
      : undefined;
  await sessionService.updateSessionAfterMessaging(
    payload.sessionId,
    payload.messageRole,
    extras,
  );
}

function handleGuestTexted(payload: GuestTextedPayload): void {
  guestMemoryService.recordGuestTexts(payload).catch((err) =>
    logger.error('Guest memory: saving guest texts failed', {
      hotelId: payload.hotelId,
      error: err instanceof Error ? err.message : String(err),
    }),
  );
}

let initialized = false;

/** Register once at application startup (see server.ts). */
export function initializeConversationSessionEventHandlers(): void {
  if (initialized) {
    return;
  }
  initialized = true;
  conversationSessionEvents.onSessionAfterMessaging(
    handleSessionAfterMessaging,
  );
  conversationSessionEvents.onGuestTexted(handleGuestTexted);
}
