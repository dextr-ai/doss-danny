/* global describe, expect, it, setImmediate */
import { ConversationMessageRole } from '../../../dtos/enum/ConversationMessageRole';
import { SessionType } from '../../../dtos/enum/SessionType';
import {
  conversationSessionEvents,
  GuestTextedPayload,
} from '../../../events/conversationSessionEvents';
import { installPgMemTestContext } from '../../../test/db/createPgMemTestContext';
import { ConversationService } from '../ConversationService';

const HOTEL_ID = '11111111-1111-1111-1111-111111111111';

describe('ConversationService guest-texted event (guest memory)', () => {
  installPgMemTestContext();

  async function save(
    sessionType: SessionType,
    roles: ConversationMessageRole[],
  ) {
    const seen: GuestTextedPayload[] = [];
    const listener = (p: GuestTextedPayload) => {
      seen.push(p);
    };
    conversationSessionEvents.onGuestTexted(listener);
    try {
      await new ConversationService().createConversationMessages(
        '22222222-2222-2222-2222-222222222222',
        '15555550142',
        roles.map((role, i) => ({
          role,
          message: `${role} message ${i}`,
          timestamp: new Date(Date.UTC(2026, 11, 3, 10, i)),
        })),
        '18285550100',
        sessionType,
        HOTEL_ID,
        false,
      );
      await new Promise((r) => setImmediate(r));
    } finally {
      conversationSessionEvents.removeListener('guest:texted', listener);
    }
    return seen;
  }

  it("reports only the guest's own text messages", async () => {
    const seen = await save(SessionType.SMS, [
      ConversationMessageRole.USER,
      ConversationMessageRole.AI,
      ConversationMessageRole.USER,
    ]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      hotelId: HOTEL_ID,
      sessionType: SessionType.SMS,
      guestPhone: '15555550142',
      messages: ['USER message 0', 'USER message 2'],
    });
    expect(seen[0].at.toISOString()).toBe('2026-12-03T10:02:00.000Z');
  });

  it('reports nothing for calls or replies without a guest message', async () => {
    expect(
      await save(SessionType.CALL, [ConversationMessageRole.USER]),
    ).toHaveLength(0);
    expect(
      await save(SessionType.SMS, [ConversationMessageRole.AI]),
    ).toHaveLength(0);
  });
});
