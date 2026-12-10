import { HotelConfiguration } from '../../models/HotelConfiguration';

const SENSITIVE_KEYS: (keyof HotelConfiguration)[] = [
  'twilio_configuration',
  'slack_configuration',
];

/** What API responses show of a hotel's Slack install: never the bot token. */
export interface SlackConfigurationSummary {
  connected: boolean;
  teamId: string;
  teamName?: string;
  installedAt: string;
  disabledAt: string | null;
}

export type SafeHotelConfiguration = Omit<
  HotelConfiguration,
  'twilio_configuration' | 'slack_configuration'
> & { slack_configuration?: SlackConfigurationSummary };

export function stripSensitiveConfigFields(
  config: HotelConfiguration,
): SafeHotelConfiguration {
  const copy = { ...config } as Record<string, unknown>;
  for (const key of SENSITIVE_KEYS) {
    delete copy[key];
  }
  const slack = config.slack_configuration;
  if (slack) {
    const summary: SlackConfigurationSummary = {
      connected: !slack.disabledAt,
      teamId: slack.teamId,
      teamName: slack.teamName,
      installedAt: slack.installedAt,
      disabledAt: slack.disabledAt ?? null,
    };
    copy.slack_configuration = summary;
  }
  return copy as SafeHotelConfiguration;
}

export function stripSensitiveConfigFromReservation<
  T extends { hotel_configuration?: HotelConfiguration | null },
>(reservation: T): T {
  if (!reservation.hotel_configuration) return reservation;
  return {
    ...reservation,
    hotel_configuration: stripSensitiveConfigFields(
      reservation.hotel_configuration,
    ),
  };
}

export function stripSensitiveConfigFromReservations<
  T extends { hotel_configuration?: HotelConfiguration | null },
>(reservations: T[]): T[] {
  return reservations.map(stripSensitiveConfigFromReservation);
}
