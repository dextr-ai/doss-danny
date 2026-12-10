const mockConfig = {
  SLACK_INSTALL_SUCCESS_URL: 'https://hotel.example.com/done',
};

jest.mock('@/config', () => ({
  __esModule: true,
  default: new Proxy(
    {},
    {
      get: (_t, key: string) =>
        key in mockConfig
          ? mockConfig[key as keyof typeof mockConfig]
          : jest.requireActual('@/config').default[key],
    },
  ),
}));

jest.mock('@/utils/kpiLogger', () => ({
  ...jest.requireActual('@/utils/kpiLogger'),
  logKpi: jest.fn(),
}));

import { BadRequestError } from '@/errors/BadRequestError';
import { NoDataError } from '@/errors/NoDataError';
import { SlackOAuthProvider } from '@/oauth/providers/SlackOAuthProvider';
import { SlackOAuthService } from '@/services/slack/slackOAuthService';
import { StubSlackTokenResolver } from '@/test/stubs/StubSlackTokenResolver';
import { decrypt } from '@/utils/encryption';
import { KpiStat, logKpi } from '@/utils/kpiLogger';

function createHarness() {
  const oauth = {
    verifyInstallState: jest.fn().mockReturnValue('hotel-1'),
    buildAuthorizeUrl: jest
      .fn()
      .mockReturnValue('https://slack.com/oauth/v2/authorize?x=1'),
    exchangeCode: jest.fn().mockResolvedValue({
      botToken: 'xoxb-secret',
      botUserId: 'UBOT',
      teamId: 'T1',
      teamName: 'Hotel Workspace',
      scopes: ['chat:write'],
    }),
  };
  const hotelRepository = {
    findById: jest.fn().mockResolvedValue({
      id: 'hotel-1',
      assistant_phone_number: '+15551234567',
    }),
  };
  const hotelConfigurations = {
    saveSlackConfiguration: jest.fn().mockResolvedValue(1),
  };
  const resolver = new StubSlackTokenResolver();
  const clearCache = jest.spyOn(resolver, 'clearCache');
  const provider = new SlackOAuthProvider(
    oauth as unknown as SlackOAuthService,
    hotelRepository,
    hotelConfigurations,
    () => resolver,
  );
  return { provider, oauth, hotelRepository, hotelConfigurations, clearCache };
}

beforeEach(() => {
  (logKpi as jest.Mock).mockReset();
  mockConfig.SLACK_INSTALL_SUCCESS_URL = 'https://hotel.example.com/done';
});

describe('SlackOAuthProvider.getAuthorizeUrl', () => {
  it('validates the state and returns the Slack authorize url', () => {
    const { provider, oauth } = createHarness();

    expect(provider.getAuthorizeUrl({ state: 's' })).toBe(
      'https://slack.com/oauth/v2/authorize?x=1',
    );
    expect(oauth.verifyInstallState).toHaveBeenCalledWith('s');
  });

  it('requires a state', () => {
    const { provider } = createHarness();

    expect(() => provider.getAuthorizeUrl({})).toThrow(BadRequestError);
  });
});

describe('SlackOAuthProvider.handleCallback', () => {
  it('stores the encrypted bot token on the hotel and redirects', async () => {
    const { provider, hotelConfigurations, clearCache } = createHarness();

    const result = await provider.handleCallback({ code: 'c', state: 's' });

    expect(hotelConfigurations.saveSlackConfiguration).toHaveBeenCalledTimes(1);
    const [hotelId, saved] =
      hotelConfigurations.saveSlackConfiguration.mock.calls[0];
    expect(hotelId).toBe('hotel-1');
    expect(saved.botToken).not.toBe('xoxb-secret');
    expect(decrypt(saved.botToken)).toBe('xoxb-secret');
    expect(saved).toMatchObject({
      teamId: 'T1',
      teamName: 'Hotel Workspace',
      botUserId: 'UBOT',
      scopes: ['chat:write'],
      disabledAt: null,
    });
    expect(clearCache).toHaveBeenCalled();
    expect(logKpi).toHaveBeenCalledWith({
      stat: KpiStat.SlackInstallCompleted,
      value: 1,
      contextName: 'SlackOAuthProvider.handleCallback',
      clientId: '+15551234567',
    });
    expect(result).toEqual({
      provider: 'slack',
      redirectTo: 'https://hotel.example.com/done',
      meta: { hotelId: 'hotel-1', teamId: 'T1', teamName: 'Hotel Workspace' },
    });
    expect(JSON.stringify(result)).not.toContain('xoxb-secret');
  });

  it('has no redirect when none is configured', async () => {
    mockConfig.SLACK_INSTALL_SUCCESS_URL = '';
    const { provider } = createHarness();

    const result = await provider.handleCallback({ code: 'c', state: 's' });

    expect(result.redirectTo).toBeUndefined();
  });

  it('rejects a bad state before exchanging the code', async () => {
    const { provider, oauth } = createHarness();
    oauth.verifyInstallState.mockImplementation(() => {
      throw new BadRequestError('bad state');
    });

    await expect(
      provider.handleCallback({ code: 'c', state: 's' }),
    ).rejects.toThrow('bad state');
    expect(oauth.exchangeCode).not.toHaveBeenCalled();
  });

  it('rejects a missing code, a missing state and a denied install', async () => {
    const { provider } = createHarness();

    await expect(provider.handleCallback({ state: 's' })).rejects.toThrow(
      /code/,
    );
    await expect(provider.handleCallback({ code: 'c' })).rejects.toThrow(
      /state/,
    );
    await expect(
      provider.handleCallback({ error: 'access_denied', state: 's' }),
    ).rejects.toThrow(/access_denied/);
  });

  it('fails for a hotel that no longer exists', async () => {
    const { provider, hotelRepository, oauth } = createHarness();
    hotelRepository.findById.mockResolvedValue(null);

    await expect(
      provider.handleCallback({ code: 'c', state: 's' }),
    ).rejects.toThrow(NoDataError);
    expect(oauth.exchangeCode).not.toHaveBeenCalled();
  });

  it('fails and reports no install when the hotel has no configuration row', async () => {
    const { provider, hotelConfigurations, clearCache } = createHarness();
    hotelConfigurations.saveSlackConfiguration.mockResolvedValue(0);

    await expect(
      provider.handleCallback({ code: 'c', state: 's' }),
    ).rejects.toThrow(NoDataError);

    expect(clearCache).not.toHaveBeenCalled();
    expect(logKpi).not.toHaveBeenCalled();
  });

  it('stores nothing when the code exchange fails', async () => {
    const { provider, oauth, hotelConfigurations } = createHarness();
    oauth.exchangeCode.mockRejectedValue(new Error('invalid_code'));

    await expect(
      provider.handleCallback({ code: 'c', state: 's' }),
    ).rejects.toThrow('invalid_code');
    expect(hotelConfigurations.saveSlackConfiguration).not.toHaveBeenCalled();
    expect(logKpi).not.toHaveBeenCalled();
  });
});
