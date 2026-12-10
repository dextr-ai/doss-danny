import { SlackError } from '../../errors/SlackError';
import { Hotel } from '../../models/Hotel';
import { HotelConfigurationRepository } from '../../repositories/HotelConfigurationRepository';
import { HotelRepository } from '../../repositories/HotelRepository';
import { decrypt } from '../../utils/encryption';

const CACHE_TTL_MS = 60_000;

export type SlackHotelLookup = Pick<
  HotelRepository,
  | 'findByTelegramCheckInGroupId'
  | 'findByTelegramTranscriptGroupId'
  | 'findByTelegramAlertsChannelId'
>;

/**
 * The hotel's chat ID columns hold Slack channel IDs for a Slack hotel, and
 * Slack events and sends only carry the channel, so the hotel is found there.
 */
export async function findHotelByChannel(
  hotels: SlackHotelLookup,
  channelId: string,
): Promise<Hotel | null> {
  return (
    (await hotels.findByTelegramCheckInGroupId(channelId)) ??
    (await hotels.findByTelegramTranscriptGroupId(channelId)) ??
    (await hotels.findByTelegramAlertsChannelId(channelId))
  );
}

/** A workspace's bot, whichever hotel it was installed for. */
export interface SlackWorkspaceInstall {
  botToken: string;
  teamId: string;
  botUserId: string;
  disabled: boolean;
}

export interface SlackChannelInstall extends SlackWorkspaceInstall {
  hotel: Hotel;
}

/** Finds the Slack install (bot token and workspace) behind a channel. */
export interface SlackTokenResolver {
  /** @returns null when no hotel owns the channel or the hotel has no Slack install */
  lookup(channelId: string): Promise<SlackChannelInstall | null>;
  /**
   * The workspace's bot token for channels no hotel owns yet (welcome and
   * `@Daisy link` replies). Every hotel in a workspace shares the same bot.
   * @returns null when no hotel has an enabled install in the workspace
   */
  lookupByTeam(teamId: string): Promise<SlackWorkspaceInstall | null>;
  /** @throws SlackError when the channel has no usable install */
  resolveByChannel(channelId: string): Promise<SlackChannelInstall>;
  /** Marks every hotel in the channel's workspace disabled after Slack rejected the token. */
  markDisabled(channelId: string): Promise<void>;
  clearCache(): void;
}

export type SlackInstallStore = Pick<
  HotelConfigurationRepository,
  | 'findSlackConfigurationByHotelId'
  | 'findHotelIdsBySlackTeamId'
  | 'setSlackDisabledAtByTeamId'
>;

export class DbSlackTokenResolver implements SlackTokenResolver {
  private readonly cache = new Map<
    string,
    { install: SlackChannelInstall; expiresAt: number }
  >();

  constructor(
    private readonly hotels: SlackHotelLookup = new HotelRepository(),
    private readonly installs: SlackInstallStore = new HotelConfigurationRepository(),
    private readonly now: () => number = Date.now,
  ) {}

  async lookup(channelId: string): Promise<SlackChannelInstall | null> {
    const cached = this.cache.get(channelId);
    if (cached && cached.expiresAt > this.now()) {
      return cached.install;
    }

    const hotel = await findHotelByChannel(this.hotels, channelId);
    if (!hotel) {
      return null;
    }
    const slack = await this.installs.findSlackConfigurationByHotelId(hotel.id);
    if (!slack) {
      return null;
    }

    const install: SlackChannelInstall = {
      hotel,
      botToken: decrypt(slack.botToken),
      teamId: slack.teamId,
      botUserId: slack.botUserId,
      disabled: Boolean(slack.disabledAt),
    };
    this.cache.set(channelId, {
      install,
      expiresAt: this.now() + CACHE_TTL_MS,
    });
    return install;
  }

  async lookupByTeam(teamId: string): Promise<SlackWorkspaceInstall | null> {
    const hotelIds = await this.installs.findHotelIdsBySlackTeamId(teamId);
    for (const hotelId of hotelIds) {
      const slack =
        await this.installs.findSlackConfigurationByHotelId(hotelId);
      if (slack && !slack.disabledAt) {
        return {
          botToken: decrypt(slack.botToken),
          teamId: slack.teamId,
          botUserId: slack.botUserId,
          disabled: false,
        };
      }
    }
    return null;
  }

  async resolveByChannel(channelId: string): Promise<SlackChannelInstall> {
    const install = await this.lookup(channelId);
    if (!install) {
      throw new SlackError(
        `No Slack install found for channel ${channelId}. Check the hotel's chat IDs and that the Slack app was installed for it.`,
      );
    }
    if (install.disabled) {
      throw new SlackError(
        `The Slack install for hotel ${install.hotel.id} is disabled (app uninstalled or token revoked). Generate a new install link.`,
      );
    }
    return install;
  }

  async markDisabled(channelId: string): Promise<void> {
    const install = await this.lookup(channelId);
    if (install) {
      await this.installs.setSlackDisabledAtByTeamId(
        install.teamId,
        new Date(),
      );
    }
    this.clearCache();
  }

  clearCache(): void {
    this.cache.clear();
  }
}

let resolver: SlackTokenResolver | undefined;

/** Shared so an install or revoke can clear what the sending side cached. */
export function getSlackTokenResolver(): SlackTokenResolver {
  resolver ??= new DbSlackTokenResolver();
  return resolver;
}
