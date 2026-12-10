import config from '../../config';

/** Bot scopes the install asks for. Keep in sync with the manifest in README/slack/. */
export const SLACK_BOT_SCOPES = [
  'chat:write',
  'channels:history',
  'groups:history',
  'channels:read',
  'groups:read',
  'reactions:read',
  'app_mentions:read',
];

/** Slack signs every request it makes to us; without the secret none can be trusted. */
export function isSlackWebhookConfigured(): boolean {
  return Boolean(config.SLACK_APP_SIGNING_SECRET);
}

export function isSlackOAuthConfigured(): boolean {
  return Boolean(
    config.SLACK_APP_CLIENT_ID &&
    config.SLACK_APP_CLIENT_SECRET &&
    config.SLACK_APP_REDIRECT_URI,
  );
}
