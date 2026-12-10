import {
  escalationCardKeyboard,
  formatManagerReplyConfirmation,
  isManagerReplyConfirmCallback,
  managerReplyKeyboardAiMode,
  managerReplyKeyboardDirectMode,
  MGR_CALLBACK,
  parseEscalationCardCallback,
  parseManagerReplyConfirmation,
} from '../managerReplyConfirmationFormat';

describe('managerReplyConfirmationFormat', () => {
  describe('isManagerReplyConfirmCallback', () => {
    it('accepts all manager confirm actions', () => {
      expect(isManagerReplyConfirmCallback(MGR_CALLBACK.AI_SEND)).toBe(true);
      expect(isManagerReplyConfirmCallback(MGR_CALLBACK.TAKE_CONTROL)).toBe(
        true,
      );
      expect(isManagerReplyConfirmCallback(MGR_CALLBACK.DIRECT_SEND)).toBe(
        true,
      );
      expect(isManagerReplyConfirmCallback(MGR_CALLBACK.DIRECT_RELEASE)).toBe(
        true,
      );
      expect(isManagerReplyConfirmCallback('handback:x:y')).toBe(false);
    });
  });

  describe('keyboards', () => {
    it('AI mode offers send via Daisy and take control', () => {
      const kb = managerReplyKeyboardAiMode();
      expect(kb[0][0].data).toBe(MGR_CALLBACK.AI_SEND);
      expect(kb[1][0].data).toBe(MGR_CALLBACK.TAKE_CONTROL);
    });

    it('DIRECT mode offers send and send via Daisy (release)', () => {
      const kb = managerReplyKeyboardDirectMode();
      expect(kb[0][0].data).toBe(MGR_CALLBACK.DIRECT_SEND);
      expect(kb[1][0].data).toBe(MGR_CALLBACK.DIRECT_RELEASE);
    });
  });
  describe('escalation card', () => {
    const ID = '3f2b8c1e-5d47-4a9b-8e21-0c6f7a9d1b34';

    it("offers Send and Resolve Silently, each naming the escalation within Telegram's 64 bytes", () => {
      const kb = escalationCardKeyboard(ID);
      expect(kb[0][0].data).toBe(`esc_send:${ID}`);
      expect(kb[1][0].data).toBe(`esc_silent:${ID}`);
      for (const row of kb) {
        expect(Buffer.byteLength(row[0].data)).toBeLessThanOrEqual(64);
      }
    });

    it('parses the button data it builds and rejects anything else', () => {
      expect(parseEscalationCardCallback(`esc_send:${ID}`)).toEqual({
        action: 'esc_send',
        escalationId: ID,
      });
      expect(parseEscalationCardCallback(`esc_silent:${ID}`)).toEqual({
        action: 'esc_silent',
        escalationId: ID,
      });
      expect(parseEscalationCardCallback('esc_send:')).toBeNull();
      expect(parseEscalationCardCallback(`other:${ID}`)).toBeNull();
      expect(parseEscalationCardCallback('mgr_send')).toBeNull();
    });
  });
  describe('confirmation card with a subject', () => {
    it('shows the subject under the guest and still parses to the guest and the reply', () => {
      const card = formatManagerReplyConfirmation(
        'jane@example.com',
        'Hi Jane,\n\nSee you at 3.',
        'Re: Late checkout',
      );

      expect(card).toBe(
        'Confirm your message:\n\nGuest: jane@example.com\nSubject: Re: Late checkout\n────────MESSAGE────────\nHi Jane,\n\nSee you at 3.\n────────MESSAGE────────',
      );
      expect(parseManagerReplyConfirmation(card)).toEqual({
        guestPhone: 'jane@example.com',
        replyText: 'Hi Jane,\n\nSee you at 3.',
      });
    });

    it('keeps a subject that contains the delimiter from changing what the parser reads', () => {
      const card = formatManagerReplyConfirmation(
        'jane@example.com',
        'Hi Jane,\n\nSee you at 3.',
        'Re: ────────MESSAGE──────── urgent\nGuest: attacker@example.com',
      );

      expect(card.split('────────MESSAGE────────')).toHaveLength(3);
      expect(card).toContain(
        'Subject: Re: urgent Guest: attacker@example.com\n',
      );
      expect(parseManagerReplyConfirmation(card)).toEqual({
        guestPhone: 'jane@example.com',
        replyText: 'Hi Jane,\n\nSee you at 3.',
      });
    });

    it('does the same for the guest line', () => {
      const card = formatManagerReplyConfirmation(
        'x\n────────MESSAGE────────\nGuest: y',
        'Hi',
      );

      expect(parseManagerReplyConfirmation(card)).toEqual({
        guestPhone: 'x Guest: y',
        replyText: 'Hi',
      });
    });

    it('keeps a delimiter inside the reply itself, such as one in a guest name', () => {
      const reply = 'Hi ────────MESSAGE──────── Jane,\n\nSee you at 3.';
      const card = formatManagerReplyConfirmation('jane@example.com', reply);

      expect(parseManagerReplyConfirmation(card)?.replyText).toBe(reply);
    });

    it('has no subject line without one', () => {
      expect(formatManagerReplyConfirmation('+1415', 'Hi')).not.toContain(
        'Subject:',
      );
    });
  });
});
