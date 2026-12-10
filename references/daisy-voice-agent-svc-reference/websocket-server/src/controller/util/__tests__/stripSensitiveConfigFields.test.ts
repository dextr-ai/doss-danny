import {
  stripSensitiveConfigFields,
  stripSensitiveConfigFromReservation,
} from '@/controller/util/stripSensitiveConfigFields';
import { HotelConfiguration } from '@/models/HotelConfiguration';

function config(
  overrides: Partial<HotelConfiguration> = {},
): HotelConfiguration {
  return { id: 'c1', hotel_id: 'h1', ...overrides } as HotelConfiguration;
}

const SLACK = {
  botToken: 'encrypted-token',
  teamId: 'T1',
  teamName: 'Hotel Workspace',
  botUserId: 'UBOT',
  scopes: ['chat:write'],
  installedAt: '2026-10-29T10:00:00.000Z',
  disabledAt: null,
};

describe('stripSensitiveConfigFields', () => {
  it('removes Twilio credentials', () => {
    const safe = stripSensitiveConfigFields(
      config({ twilio_configuration: { accountSid: 'AC1' } as never }),
    );

    expect(safe).not.toHaveProperty('twilio_configuration');
  });

  it('replaces the Slack install with a summary that has no token', () => {
    const safe = stripSensitiveConfigFields(
      config({ slack_configuration: SLACK }),
    );

    expect(safe.slack_configuration).toEqual({
      connected: true,
      teamId: 'T1',
      teamName: 'Hotel Workspace',
      installedAt: '2026-10-29T10:00:00.000Z',
      disabledAt: null,
    });
    expect(JSON.stringify(safe)).not.toContain('encrypted-token');
    expect(JSON.stringify(safe)).not.toContain('UBOT');
  });

  it('reports a disabled install as not connected', () => {
    const safe = stripSensitiveConfigFields(
      config({
        slack_configuration: {
          ...SLACK,
          disabledAt: '2026-10-30T08:00:00.000Z',
        },
      }),
    );

    expect(safe.slack_configuration).toMatchObject({
      connected: false,
      disabledAt: '2026-10-30T08:00:00.000Z',
    });
  });

  it('leaves a hotel without Slack without the field', () => {
    expect(stripSensitiveConfigFields(config())).not.toHaveProperty(
      'slack_configuration',
    );
    expect(
      stripSensitiveConfigFields(config({ slack_configuration: null })),
    ).not.toHaveProperty('slack_configuration');
  });

  it('strips the nested configuration of a reservation', () => {
    const reservation = stripSensitiveConfigFromReservation({
      id: 'r1',
      hotel_configuration: config({ slack_configuration: SLACK }),
    });

    expect(JSON.stringify(reservation)).not.toContain('encrypted-token');
  });
});
