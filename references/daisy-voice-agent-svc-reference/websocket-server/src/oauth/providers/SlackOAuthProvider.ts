import config from '../../config';
import { BadRequestError } from '../../errors/BadRequestError';
import { NoDataError } from '../../errors/NoDataError';
import { HotelRepository } from '../../repositories/HotelRepository';
import {
  HotelConfigurationService,
  hotelConfigurationService,
} from '../../services/hotelConfiguration/hotelConfigurationService';
import {
  SlackOAuthService,
  slackOAuthService,
} from '../../services/slack/slackOAuthService';
import {
  getSlackTokenResolver,
  SlackTokenResolver,
} from '../../services/slack/slackTokenResolver';
import { encrypt } from '../../utils/encryption';
import { KpiStat, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { IOAuthProvider, OAuthCallbackResult } from '../IOAuthProvider';

/**
 * "Add to Slack" install of the Daisy bot into a hotel's workspace. The hotel
 * comes from the signed `state` of the install link, and the encrypted bot
 * token is stored on the hotel's `slack_configuration`.
 */
export class SlackOAuthProvider implements IOAuthProvider {
  readonly name = 'slack';

  constructor(
    private readonly oauth: SlackOAuthService = slackOAuthService,
    private readonly hotelRepository: Pick<
      HotelRepository,
      'findById'
    > = new HotelRepository(),
    private readonly hotelConfigurations: Pick<
      HotelConfigurationService,
      'saveSlackConfiguration'
    > = hotelConfigurationService,
    private readonly resolver: () => SlackTokenResolver = getSlackTokenResolver,
  ) {}

  getAuthorizeUrl(query: Record<string, unknown>): string {
    const { state } = query;
    if (typeof state !== 'string' || !state) {
      throw new BadRequestError('state query param is required');
    }
    this.oauth.verifyInstallState(state);
    return this.oauth.buildAuthorizeUrl(state);
  }

  async handleCallback(
    query: Record<string, unknown>,
  ): Promise<OAuthCallbackResult> {
    const { code, state, error } = query;
    if (typeof error === 'string' && error) {
      throw new BadRequestError(`Slack install was not completed: ${error}`);
    }
    if (typeof code !== 'string' || !code) {
      throw new BadRequestError('code query param is required');
    }
    if (typeof state !== 'string' || !state) {
      throw new BadRequestError('state query param is required');
    }

    const hotelId = this.oauth.verifyInstallState(state);
    const hotel = await this.hotelRepository.findById(hotelId);
    if (!hotel) {
      throw new NoDataError(`No hotel found with ID: ${hotelId}`);
    }

    const grant = await this.oauth.exchangeCode(code);
    const updatedRows = await this.hotelConfigurations.saveSlackConfiguration(
      hotelId,
      {
        botToken: encrypt(grant.botToken),
        botUserId: grant.botUserId,
        teamId: grant.teamId,
        teamName: grant.teamName,
        scopes: grant.scopes,
        installedAt: new Date().toISOString(),
        disabledAt: null,
      },
    );
    if (updatedRows === 0) {
      throw new NoDataError(
        `No hotel configuration found for hotel ID: ${hotelId}`,
      );
    }
    this.resolver().clearCache();

    logger.info('SlackOAuthProvider::handleCallback - Slack install complete', {
      hotelId,
      teamId: grant.teamId,
    });
    logKpi({
      stat: KpiStat.SlackInstallCompleted,
      value: 1,
      contextName: 'SlackOAuthProvider.handleCallback',
      clientId: hotel.assistant_phone_number,
    });

    return {
      provider: this.name,
      redirectTo: config.SLACK_INSTALL_SUCCESS_URL || undefined,
      meta: { hotelId, teamId: grant.teamId, teamName: grant.teamName },
    };
  }
}
