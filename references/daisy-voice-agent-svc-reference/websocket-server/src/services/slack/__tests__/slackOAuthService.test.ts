const mockPost = jest.fn();
const mockIsAxiosError = jest.fn();

jest.mock('axios', () => ({
  __esModule: true,
  isAxiosError: (error: unknown) => mockIsAxiosError(error),
  default: {
    post: (...args: unknown[]) => mockPost(...args),
    isAxiosError: (error: unknown) => mockIsAxiosError(error),
  },
}));

jest.mock('@/config', () => ({
  __esModule: true,
  default: {
    ...jest.requireActual('@/config').default,
    JWT_SECRET: 'jwt-secret',
    PUBLIC_URL: 'https://daisy.example.com/',
    SLACK_APP_CLIENT_ID: 'client-id',
    SLACK_APP_CLIENT_SECRET: 'super-secret-client-secret',
    SLACK_APP_REDIRECT_URI: 'https://daisy.example.com/oauth/slack/callback',
  },
}));

import config from '@/config';
import { BadRequestError } from '@/errors/BadRequestError';
import { SlackError } from '@/errors/SlackError';
import { SLACK_BOT_SCOPES } from '@/services/slack/slackConfig';
import { SlackOAuthService } from '@/services/slack/slackOAuthService';
import jwt from 'jsonwebtoken';

const service = new SlackOAuthService();

beforeEach(() => {
  mockPost.mockReset();
  mockIsAxiosError.mockReset().mockReturnValue(false);
});

describe('install state', () => {
  it('round-trips the hotel id', () => {
    expect(
      service.verifyInstallState(service.createInstallState('hotel-1')),
    ).toBe('hotel-1');
  });

  it('rejects garbage, other purposes, other secrets and expired links', () => {
    expect(() => service.verifyInstallState('nope')).toThrow(BadRequestError);
    expect(() =>
      service.verifyInstallState(
        jwt.sign({ purpose: 'other', hotelId: 'h' }, 'jwt-secret'),
      ),
    ).toThrow(/failed validation/);
    expect(() =>
      service.verifyInstallState(
        jwt.sign({ purpose: 'slack_oauth', hotelId: 'h' }, 'other-secret'),
      ),
    ).toThrow(BadRequestError);
    expect(() =>
      service.verifyInstallState(
        jwt.sign({ purpose: 'slack_oauth', hotelId: 'h' }, 'jwt-secret', {
          expiresIn: -10,
        }),
      ),
    ).toThrow(/Invalid or expired/);
  });

  it('builds a 72 hour link on the public url', () => {
    const { url, expiresInHours } = service.buildInstallLink('hotel-1');

    expect(expiresInHours).toBe(72);
    expect(
      url.startsWith('https://daisy.example.com/oauth/slack/connect?state='),
    ).toBe(true);
    const state = decodeURIComponent(url.split('state=')[1]);
    expect(service.verifyInstallState(state)).toBe('hotel-1');
  });
});

describe('buildInstallLink when Slack OAuth is not configured', () => {
  it('fails instead of handing out a link that cannot be completed', () => {
    const clientId = config.SLACK_APP_CLIENT_ID;
    config.SLACK_APP_CLIENT_ID = '';
    try {
      expect(() => service.buildInstallLink('hotel-1')).toThrow(
        /Slack OAuth is not configured/,
      );
    } finally {
      config.SLACK_APP_CLIENT_ID = clientId;
    }
  });
});

describe('buildAuthorizeUrl', () => {
  it('asks for the bot scopes and carries the state', () => {
    const url = new URL(service.buildAuthorizeUrl('the-state'));

    expect(url.origin + url.pathname).toBe(
      'https://slack.com/oauth/v2/authorize',
    );
    expect(url.searchParams.get('client_id')).toBe('client-id');
    expect(url.searchParams.get('scope')).toBe(SLACK_BOT_SCOPES.join(','));
    expect(url.searchParams.get('state')).toBe('the-state');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://daisy.example.com/oauth/slack/callback',
    );
  });
});

describe('exchangeCode', () => {
  it('returns the bot grant', async () => {
    mockPost.mockResolvedValue({
      data: {
        ok: true,
        access_token: 'xoxb-1',
        bot_user_id: 'UBOT',
        scope: 'chat:write,channels:history',
        team: { id: 'T1', name: 'Hotel Workspace' },
      },
    });

    await expect(service.exchangeCode('code-1')).resolves.toEqual({
      botToken: 'xoxb-1',
      botUserId: 'UBOT',
      teamId: 'T1',
      teamName: 'Hotel Workspace',
      scopes: ['chat:write', 'channels:history'],
    });
    expect(mockPost.mock.calls[0][0]).toBe(
      'https://slack.com/api/oauth.v2.access',
    );
    expect(mockPost.mock.calls[0][1]).toContain('code=code-1');
  });

  it('reports the Slack error code when Slack refuses the code', async () => {
    mockPost.mockResolvedValue({ data: { ok: false, error: 'invalid_code' } });

    await expect(service.exchangeCode('bad')).rejects.toThrow(/invalid_code/);
  });

  it('never lets the client secret escape in a transport error', async () => {
    const axiosError = Object.assign(new Error('Request failed'), {
      config: { data: 'client_secret=super-secret-client-secret&code=c' },
      response: { status: 502 },
    });
    mockPost.mockRejectedValue(axiosError);
    mockIsAxiosError.mockReturnValue(true);

    const failure = await service.exchangeCode('c').catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(SlackError);
    expect((failure as Error).message).toBe(
      'Slack authorization code exchange failed (status 502)',
    );
    expect(JSON.stringify(failure)).not.toContain('super-secret-client-secret');
  });
});
