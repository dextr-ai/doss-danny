import { createHttpClient } from '../../utils/httpClient';

const SLACK_API_BASE_URL = 'https://slack.com/api';

/** Slack answers HTTP 200 with `ok: false` and an `error` code when a call fails. */
export interface SlackApiResponse {
  ok: boolean;
  error?: string;
  ts?: string;
  [key: string]: unknown;
}

/** Calls a Slack Web API method with a workspace's bot token. */
export interface SlackApiClient {
  call(
    method: string,
    token: string,
    body: Record<string, unknown>,
  ): Promise<SlackApiResponse>;
}

const REDACTED_BODY_FIELDS = ['text', 'blocks', 'attachments', 'message'];

/**
 * Escalation and transcript messages carry guest phone numbers and
 * conversation text, in the request and echoed back in the response, so the
 * message content is kept out of the request/response logs.
 */
export function redactSlackBody(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return body;
  }
  const redacted: Record<string, unknown> = { ...body };
  for (const field of REDACTED_BODY_FIELDS) {
    if (field in redacted) {
      redacted[field] = '[REDACTED]';
    }
  }
  return redacted;
}

const slackHttpClient = createHttpClient('slack-api', {
  timeout: 10000,
  redactBody: redactSlackBody,
});

export class HttpSlackApiClient implements SlackApiClient {
  async call(
    method: string,
    token: string,
    body: Record<string, unknown>,
  ): Promise<SlackApiResponse> {
    const response = await slackHttpClient.post<SlackApiResponse>(
      `${SLACK_API_BASE_URL}/${method}`,
      body,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=utf-8',
        },
      },
    );
    return response.data;
  }
}
