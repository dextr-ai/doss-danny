import axios from 'axios';
import jwt from 'jsonwebtoken';
import config from '../../config';
import { BadRequestError } from '../../errors/BadRequestError';
import { SlackError } from '../../errors/SlackError';
import logger from '../../utils/logger';
import { isSlackOAuthConfigured, SLACK_BOT_SCOPES } from './slackConfig';

const SLACK_AUTHORIZE_URL = 'https://slack.com/oauth/v2/authorize';
const SLACK_TOKEN_URL = 'https://slack.com/api/oauth.v2.access';
const STATE_PURPOSE = 'slack_oauth';
const STATE_TTL = '72h';

interface SlackInstallStatePayload {
  purpose: string;
  hotelId: string;
}

export interface SlackInstallGrant {
  botToken: string;
  botUserId: string;
  teamId: string;
  teamName?: string;
  scopes: string[];
}

interface SlackOAuthAccessResponse {
  ok: boolean;
  error?: string;
  access_token?: string;
  scope?: string;
  bot_user_id?: string;
  team?: { id?: string; name?: string };
}

/**
 * Slack "Add to Slack" install: a signed link per hotel, the authorize URL and
 * the code exchange. The signed state is what ties an install to a hotel, so
 * only Daisy staff (who create the link) can start one.
 */
export class SlackOAuthService {
  createInstallState(hotelId: string): string {
    if (!config.JWT_SECRET) {
      throw new BadRequestError('JWT_SECRET is not configured');
    }
    return jwt.sign({ purpose: STATE_PURPOSE, hotelId }, config.JWT_SECRET, {
      expiresIn: STATE_TTL,
    });
  }

  /** @returns the hotel the install link was created for */
  verifyInstallState(state: string): string {
    if (!config.JWT_SECRET) {
      throw new BadRequestError('JWT_SECRET is not configured');
    }

    let payload: SlackInstallStatePayload;
    try {
      payload = jwt.verify(
        state,
        config.JWT_SECRET,
      ) as SlackInstallStatePayload;
    } catch (error) {
      throw new BadRequestError(
        `Invalid or expired Slack install link: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    if (payload.purpose !== STATE_PURPOSE || !payload.hotelId) {
      throw new BadRequestError('Slack install link failed validation');
    }
    return payload.hotelId;
  }

  /** Daisy URL a hotel admin opens; it redirects on to Slack. */
  buildInstallLink(hotelId: string): { url: string; expiresInHours: number } {
    this.requireConfigured();
    const base = config.PUBLIC_URL.replace(/\/+$/, '');
    if (!base) {
      throw new BadRequestError('PUBLIC_URL is not configured');
    }
    const state = this.createInstallState(hotelId);
    return {
      url: `${base}/oauth/slack/connect?state=${encodeURIComponent(state)}`,
      expiresInHours: 72,
    };
  }

  buildAuthorizeUrl(state: string): string {
    this.requireConfigured();
    const url = new URL(SLACK_AUTHORIZE_URL);
    url.searchParams.set('client_id', config.SLACK_APP_CLIENT_ID);
    url.searchParams.set('scope', SLACK_BOT_SCOPES.join(','));
    url.searchParams.set('redirect_uri', config.SLACK_APP_REDIRECT_URI);
    url.searchParams.set('state', state);
    return url.toString();
  }

  async exchangeCode(code: string): Promise<SlackInstallGrant> {
    this.requireConfigured();
    const body = new URLSearchParams({
      client_id: config.SLACK_APP_CLIENT_ID,
      client_secret: config.SLACK_APP_CLIENT_SECRET,
      code,
      redirect_uri: config.SLACK_APP_REDIRECT_URI,
    });

    let data: SlackOAuthAccessResponse;
    try {
      const response = await axios.post<SlackOAuthAccessResponse>(
        SLACK_TOKEN_URL,
        body.toString(),
        {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          timeout: config.API_TIMEOUT,
        },
      );
      data = response.data;
    } catch (error: unknown) {
      // The raw AxiosError serializes the request body (client_secret and the
      // authorization code), so it must never reach the error logging.
      const status = axios.isAxiosError(error)
        ? error.response?.status
        : undefined;
      logger.error(
        `SlackOAuthService::exchangeCode - token endpoint returned ${status ?? 'no response'}`,
      );
      throw new SlackError(
        `Slack authorization code exchange failed${status ? ` (status ${status})` : ''}`,
      );
    }

    if (!data.ok || !data.access_token || !data.bot_user_id || !data.team?.id) {
      logger.error(
        `SlackOAuthService::exchangeCode - Slack refused the code: ${data.error ?? 'incomplete response'}`,
      );
      throw new SlackError(
        `Slack authorization code exchange failed: ${data.error ?? 'incomplete response'}`,
      );
    }

    return {
      botToken: data.access_token,
      botUserId: data.bot_user_id,
      teamId: data.team.id,
      teamName: data.team.name,
      scopes: data.scope ? data.scope.split(',') : [],
    };
  }

  private requireConfigured(): void {
    if (!isSlackOAuthConfigured()) {
      throw new BadRequestError(
        'Slack OAuth is not configured (SLACK_APP_CLIENT_ID, SLACK_APP_CLIENT_SECRET, SLACK_APP_REDIRECT_URI)',
      );
    }
  }
}

export const slackOAuthService = new SlackOAuthService();
