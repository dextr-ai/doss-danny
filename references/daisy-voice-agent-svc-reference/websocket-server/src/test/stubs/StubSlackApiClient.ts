import {
  SlackApiClient,
  SlackApiResponse,
} from '../../services/slack/slackApiClient';

interface BlockLike {
  type: string;
  text?: { text?: string };
  elements?: Array<{ text?: { text?: string }; value?: string }>;
}

export interface StubSlackMessage {
  ts: string;
  channel: string;
  /** Present for a thread reply; the `ts` of the thread root. */
  threadTs?: string;
  text: string;
  blocks?: BlockLike[];
  /** Bot token the message was posted with. */
  token: string;
  /** Number of times the message was edited after it was posted. */
  edits: number;
}

export interface StubSlackCall {
  method: string;
  token: string;
  body: Record<string, unknown>;
}

/**
 * In-memory Slack Web API. Keeps every message posted through it, so a test can
 * read what a channel would show. Pass it as `api` to `SlackNotificationService`.
 */
export class StubSlackApiClient implements SlackApiClient {
  readonly messages: StubSlackMessage[] = [];
  readonly calls: StubSlackCall[] = [];
  /** Answers the next calls with this Slack error code (`ok: false`), then goes back to normal. */
  failNextWith: string[] = [];
  private nextTs = 100;

  async call(
    method: string,
    token: string,
    body: Record<string, unknown>,
  ): Promise<SlackApiResponse> {
    this.calls.push({ method, token, body });

    const error = this.failNextWith.shift();
    if (error) {
      return { ok: false, error };
    }

    const channel = String(body.channel);
    switch (method) {
      case 'chat.postMessage': {
        const message: StubSlackMessage = {
          ts: `1700000000.${String(this.nextTs++).padStart(6, '0')}`,
          channel,
          threadTs: body.thread_ts ? String(body.thread_ts) : undefined,
          text: String(body.text),
          blocks: body.blocks as BlockLike[] | undefined,
          token,
          edits: 0,
        };
        this.messages.push(message);
        return { ok: true, ts: message.ts };
      }
      case 'chat.update': {
        const message = this.find(channel, String(body.ts));
        if (!message) {
          return { ok: false, error: 'message_not_found' };
        }
        message.text = String(body.text);
        const blocks = body.blocks as BlockLike[] | undefined;
        message.blocks = blocks?.length ? blocks : undefined;
        message.edits += 1;
        return { ok: true, ts: message.ts };
      }
      case 'chat.delete': {
        const index = this.messages.findIndex(
          (m) => m.channel === channel && m.ts === String(body.ts),
        );
        if (index < 0) {
          return { ok: false, error: 'message_not_found' };
        }
        this.messages.splice(index, 1);
        return { ok: true };
      }
      default:
        return { ok: false, error: 'unknown_method' };
    }
  }

  inChannel(channel: string): StubSlackMessage[] {
    return this.messages.filter((m) => m.channel === channel);
  }

  find(channel: string, ts: string): StubSlackMessage | undefined {
    return this.messages.find((m) => m.channel === channel && m.ts === ts);
  }

  /** What a user reads: the text blocks of a message with buttons, otherwise its text. */
  textOf(message: StubSlackMessage): string {
    if (message.blocks) {
      return message.blocks
        .filter((b) => b.type === 'section')
        .map((b) => b.text?.text ?? '')
        .join('\n');
    }
    return message.text;
  }

  /** Buttons of a message as `{ title, data }`, where `data` is what a click sends back. */
  buttonsOf(message: StubSlackMessage): Array<{ title: string; data: string }> {
    return (message.blocks ?? [])
      .filter((b) => b.type === 'actions')
      .flatMap((b) => b.elements ?? [])
      .map((e) => ({ title: e.text?.text ?? '', data: e.value ?? '' }));
  }
}
