import { SlackError } from '../../errors/SlackError';
import { Hotel } from '../../models/Hotel';
import {
  SlackChannelInstall,
  SlackTokenResolver,
  SlackWorkspaceInstall,
} from '../../services/slack/slackTokenResolver';

/** Resolver backed by a fixed channel map, for tests that do not need the database. */
export class StubSlackTokenResolver implements SlackTokenResolver {
  readonly disabledChannels: string[] = [];
  private readonly installs = new Map<string, SlackChannelInstall>();
  private workspace: SlackWorkspaceInstall | null = null;

  constructor(
    readonly teamId = 'T1',
    readonly botToken = 'xoxb-test',
    readonly botUserId = 'UBOT',
  ) {}

  addChannel(channelId: string, hotel: Partial<Hotel> = {}): this {
    this.installs.set(channelId, {
      hotel: {
        id: 1,
        assistant_phone_number: '+15551234567',
        ...hotel,
      } as Hotel,
      botToken: this.botToken,
      teamId: this.teamId,
      botUserId: this.botUserId,
      disabled: false,
    });
    this.workspace = {
      botToken: this.botToken,
      teamId: this.teamId,
      botUserId: this.botUserId,
      disabled: false,
    };
    return this;
  }

  disable(channelId: string): void {
    const install = this.installs.get(channelId);
    if (install) {
      install.disabled = true;
    }
  }

  async lookup(channelId: string): Promise<SlackChannelInstall | null> {
    return this.installs.get(channelId) ?? null;
  }

  async lookupByTeam(teamId: string): Promise<SlackWorkspaceInstall | null> {
    return this.workspace && this.workspace.teamId === teamId
      ? this.workspace
      : null;
  }

  async resolveByChannel(channelId: string): Promise<SlackChannelInstall> {
    const install = this.installs.get(channelId);
    if (!install || install.disabled) {
      throw new SlackError(`No usable Slack install for channel ${channelId}`);
    }
    return install;
  }

  async markDisabled(channelId: string): Promise<void> {
    this.disabledChannels.push(channelId);
    for (const install of this.installs.values()) {
      install.disabled = true;
    }
  }

  clearCache(): void {}
}
