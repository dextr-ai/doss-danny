import {
  SLACK_SIGNATURE_MAX_AGE_SECONDS,
  verifySlackSignature,
} from '@/services/slack/slackSignature';
import { createHmac } from 'node:crypto';

const SECRET = 'signing-secret';
const NOW = 1_700_000_000;
const BODY = '{"type":"event_callback"}';

function sign(body: string, timestamp: number, secret = SECRET): string {
  return `v0=${createHmac('sha256', secret)
    .update(`v0:${timestamp}:${body}`)
    .digest('hex')}`;
}

function verify(
  overrides: Partial<Parameters<typeof verifySlackSignature>[0]> = {},
) {
  return verifySlackSignature({
    signingSecret: SECRET,
    timestamp: String(NOW),
    signature: sign(BODY, NOW),
    rawBody: BODY,
    nowSeconds: NOW,
    ...overrides,
  });
}

describe('verifySlackSignature', () => {
  it('accepts a correctly signed request, as a string or a Buffer', () => {
    expect(verify()).toBe(true);
    expect(verify({ rawBody: Buffer.from(BODY) })).toBe(true);
  });

  it('rejects a signature made with another secret', () => {
    expect(verify({ signature: sign(BODY, NOW, 'other') })).toBe(false);
  });

  it('rejects a body that was changed after signing', () => {
    expect(verify({ rawBody: `${BODY} ` })).toBe(false);
  });

  it('rejects a request older (or newer) than five minutes', () => {
    const old = NOW - SLACK_SIGNATURE_MAX_AGE_SECONDS - 1;
    expect(verify({ timestamp: String(old), signature: sign(BODY, old) })).toBe(
      false,
    );
    const edge = NOW - SLACK_SIGNATURE_MAX_AGE_SECONDS;
    expect(
      verify({ timestamp: String(edge), signature: sign(BODY, edge) }),
    ).toBe(true);
    const future = NOW + SLACK_SIGNATURE_MAX_AGE_SECONDS + 1;
    expect(
      verify({ timestamp: String(future), signature: sign(BODY, future) }),
    ).toBe(false);
  });

  it('rejects missing headers, an unset secret and a malformed timestamp', () => {
    expect(verify({ signature: undefined })).toBe(false);
    expect(verify({ timestamp: undefined })).toBe(false);
    expect(verify({ signingSecret: '' })).toBe(false);
    expect(verify({ timestamp: 'abc' })).toBe(false);
    expect(verify({ signature: 'v0=short' })).toBe(false);
  });
});
