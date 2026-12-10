import { hotelConfigurationSchema } from '@/validators/hotelConfigurationSchema';
import { updateHotelSchema } from '@/validators/hotelSchema';

describe('hotel notification_type', () => {
  it.each(['telegram', 'teams', 'slack', 'email'])('accepts %s', (type) => {
    const { error } = updateHotelSchema.validate({ notification_type: type });

    expect(error).toBeUndefined();
  });

  it('rejects an unknown chat provider and lists the valid ones', () => {
    const { error } = updateHotelSchema.validate({
      notification_type: 'discord',
    });

    expect(error?.message).toBe(
      'notification_type must be one of: telegram, teams, slack, email',
    );
  });

  it('accepts email addresses in the chat columns of an email hotel', () => {
    const { error } = updateHotelSchema.validate({
      notification_type: 'email',
      telegram_check_in_group_id: 'frontdesk@hotel.test',
      telegram_alerts_group_id: 'frontdesk@hotel.test, gm@hotel.test',
      telegram_transcript_group_id: '',
    });

    expect(error).toBeUndefined();
  });

  it('rejects a chat id in the columns of an email hotel', () => {
    const { error } = updateHotelSchema.validate({
      notification_type: 'email',
      telegram_alerts_group_id: '-100123456',
    });

    expect(error?.message).toBe(
      'telegram_alerts_group_id must be an email address or a comma-separated list of them when notification_type is email',
    );
  });
});

describe('hotelConfigurationSchema slack_configuration', () => {
  it('drops a slack_configuration sent through the API, so only the OAuth callback can write it', () => {
    const { value } = hotelConfigurationSchema.validate(
      {
        slack_configuration: { botToken: 'xoxb-attacker', teamId: 'T9' },
      },
      { context: { isUpdate: true }, abortEarly: false, stripUnknown: true },
    );

    expect(value).not.toHaveProperty('slack_configuration');
  });
});
