import { createHmac, timingSafeEqual } from 'node:crypto';

/** Slack's guidance: reject anything older than five minutes to stop replays. */
export const SLACK_SIGNATURE_MAX_AGE_SECONDS = 300;

export const SLACK_SIGNATURE_HEADER = 'x-slack-signature';
export const SLACK_TIMESTAMP_HEADER = 'x-slack-request-timestamp';

/**
 * Checks Slack's request signature: `v0=` plus the HMAC-SHA256 of
 * `v0:{timestamp}:{raw body}` keyed with the app's signing secret.
 */
export function verifySlackSignature(params: {
  signingSecret: string;
  timestamp: string | undefined;
  signature: string | undefined;
  rawBody: string | Buffer;
  nowSeconds?: number;
}): boolean {
  const { signingSecret, timestamp, signature, rawBody } = params;
  if (!signingSecret || !timestamp || !signature) {
    return false;
  }

  const requestSeconds = Number(timestamp);
  const nowSeconds = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (
    !Number.isFinite(requestSeconds) ||
    Math.abs(nowSeconds - requestSeconds) > SLACK_SIGNATURE_MAX_AGE_SECONDS
  ) {
    return false;
  }

  const body = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const expected = `v0=${createHmac('sha256', signingSecret)
    .update(`v0:${timestamp}:${body}`)
    .digest('hex')}`;

  const expectedBuffer = Buffer.from(expected);
  const signatureBuffer = Buffer.from(signature);
  return (
    expectedBuffer.length === signatureBuffer.length &&
    timingSafeEqual(expectedBuffer, signatureBuffer)
  );
}
