/** The previewing call runs the reply rewrite (and reads the mailbox) before it answers. */
export const EMAIL_PREVIEW_TIMEOUT_MS = 30000;

/** Longer than the agent timeout, so a Send still waiting on the agent is never reclaimed. */
export const EMAIL_SEND_CLAIM_LEASE_MS = 120000;

/** `code` in the escalation agent's 409 body when the email was already answered, from the dashboard or the mailbox. */
export const EMAIL_ALREADY_ANSWERED_CODE = 'already_answered';

export const EMAIL_PREVIEW_FAILED_MESSAGE =
  '⚠️ Could not prepare the preview. Reply to the escalation again.';
export const EMAIL_SEND_FAILED_MESSAGE =
  '⚠️ Could not send the reply. Press Send to try again.';
export const EMAIL_PREVIEW_OUTDATED_MESSAGE =
  '⚠️ This preview is out of date. Reply to the escalation again.';
export const EMAIL_ALREADY_ANSWERED_MESSAGE =
  'ℹ️ This email was already answered, so nothing was sent.';
export const EMAIL_CARD_UNREADABLE_MESSAGE =
  '⚠️ Could not read this confirmation. Reply to the escalation again.';
export const ESCALATION_NOT_FOUND_MESSAGE = '⚠️ This escalation was not found.';
export const EMAIL_REPLY_IN_PROGRESS_MESSAGE =
  '⏳ A reply is already being sent.';
export const ESCALATION_ALREADY_HANDLED_MESSAGE =
  'ℹ️ This escalation was already handled.';
