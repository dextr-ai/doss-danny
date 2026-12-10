import { MewsIntegrationWebhookPayload } from '../types';

/**
 * Mews sends both webhook kinds to the same URL; an Integration webhook is the
 * one with a top-level `Action` (the General Webhook has `Events` instead).
 */
export function isMewsIntegrationWebhookPayload(
  body: unknown,
): body is MewsIntegrationWebhookPayload {
  return (
    typeof body === 'object' &&
    body !== null &&
    typeof (body as { Action?: unknown }).Action === 'string'
  );
}
