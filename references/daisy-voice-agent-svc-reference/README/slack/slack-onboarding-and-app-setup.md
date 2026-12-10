# Slack: app setup and hotel onboarding

Runbook for the Slack chat integration (escalations, alerts, call transcripts, manager replies, reactions and button clicks). This file covers only the setup steps. How the integration works in code is in the "Chat notifications" section of the root `README.md`.

This is a different thing from the existing `SlackService` (`services/slack/slackService.ts`), which posts Daisy's own internal monitoring alerts through an incoming webhook. The hotel-facing integration described here is a Slack **bot app** that hotels install into their own workspace.

There are four parts:

1. One-time setup on the Daisy side (Slack app, credentials, env vars).
2. Testing in Daisy's own Slack workspace.
3. Onboarding each hotel.
4. Operating it afterwards (revocations, rotation, troubleshooting).

Slack's menu names and the app manifest schema change over time. Treat the labels below as a guide and check them against the current Slack docs when you do the setup.

## How it works (read this first)

- Daisy owns **one** Slack app. Each hotel installs it into **its own workspace** through an "Add to Slack" OAuth flow.
- The install gives Daisy a bot token (`xoxb-...`) for that workspace. Daisy encrypts it (AES-256-GCM, same helper as the PMS credentials) and stores it on the hotel in `hotel_configurations.slack_configuration`.
- The hotel's chat IDs live in the same columns Telegram and Teams use: `telegram_check_in_group_id`, `telegram_alerts_group_id`, `telegram_transcript_group_id`. For a Slack hotel they hold Slack channel IDs (`C0123456789`, or `G...` for a private channel). `hotels.notification_type` is set to `slack`.
- Slack calls Daisy at two URLs: Events (messages, reactions, installs and uninstalls) and Interactivity (button clicks). Both are verified with the app's signing secret.
- Slack requires an answer within 3 seconds, so Daisy replies `200` first and processes the event afterwards.

## Part 1: Daisy side, one time

### 1.1 Create the Slack app

1. Go to https://api.slack.com/apps and choose **Create New App**, then **From a manifest**.
2. Pick Daisy's own workspace (the one that will own the app), not a hotel's.
3. Paste the manifest below. Replace `<our-domain>`.

```yaml
display_information:
  name: Daisy
  description: Hotel escalations, alerts and call transcripts.
  background_color: "#1f2937"
features:
  bot_user:
    display_name: Daisy
    always_online: true
oauth_config:
  redirect_urls:
    - https://<our-domain>/oauth/slack/callback
  scopes:
    bot:
      - chat:write
      - channels:history
      - groups:history
      - channels:read
      - groups:read
      - reactions:read
      - app_mentions:read
settings:
  event_subscriptions:
    request_url: https://<our-domain>/webhook/slack/events
    bot_events:
      - message.channels
      - message.groups
      - reaction_added
      - app_mention
      - member_joined_channel
      - app_uninstalled
      - tokens_revoked
  interactivity:
    is_enabled: true
    request_url: https://<our-domain>/webhook/slack/interactions
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
```

What each scope is for:

- `chat:write`: post, edit and delete the messages Daisy sends.
- `channels:history` / `groups:history`: receive thread replies in public / private channels (`message.channels`, `message.groups`).
- `channels:read` / `groups:read`: receive `member_joined_channel`, which is how Daisy learns it was invited to a channel.
- `reactions:read`: receive `reaction_added` (the "mark escalation done" reaction).
- `app_mentions:read`: receive `@Daisy link` so someone can ask for a channel's ID.

Do not turn on **token rotation**. Daisy stores a non-expiring bot token and has no refresh job for Slack.

`files:read` is deliberately not requested. Images attached to a manager's reply are not forwarded to the guest in the first version, same as Teams.

### 1.2 Get the credentials

On the app's **Basic Information** page, record:

- `SLACK_APP_CLIENT_ID`: Client ID.
- `SLACK_APP_CLIENT_SECRET`: Client Secret.
- `SLACK_APP_SIGNING_SECRET`: Signing Secret. Slack signs every request to Daisy with it.

Do not commit these. Store them where the other secrets are stored, and note who owns the app so the secret can be rotated.

### 1.3 Add the env vars

Add to each environment's secrets (also listed in `.env.example` and read in `config.ts`):

| Variable | Value |
|----------|-------|
| `SLACK_APP_CLIENT_ID` | Client ID from 1.2 |
| `SLACK_APP_CLIENT_SECRET` | Client Secret from 1.2 |
| `SLACK_APP_SIGNING_SECRET` | Signing Secret from 1.2 |
| `SLACK_APP_REDIRECT_URI` | `https://<our-domain>/oauth/slack/callback`, exactly as in the manifest |
| `SLACK_INSTALL_SUCCESS_URL` | Optional. Page the hotel admin lands on after installing. Without it they see a short JSON confirmation |

`JWT_SECRET` (signs the install link) and `ENCRYPTION_SECRET` (encrypts the bot token) must already be set. The existing `SLACK_DAISY_ALERT_WEBHOOK_URL` and `DEXTR_SLACK_*` variables are for Daisy's internal alerts and are unrelated.

Run `npm run migrate` so the `hotel_configurations.slack_configuration` migration is applied. Without the Slack variables, `/webhook/slack/*` answers 503 and `slack` hotels cannot be used.

### 1.4 Turn on distribution

A hotel can only install the app into its workspace if the app is distributable.

1. In the app settings, open **Manage Distribution**.
2. Complete the checklist (valid HTTPS redirect URL, no hard-coded secrets in the app page) and choose **Activate Public Distribution**.
3. You do not need to list the app in the Slack Marketplace. Unlisted distribution is enough: hotels install through the link Daisy generates. A Marketplace listing needs Slack's review and is only worth it if hotels should find the app by searching.

Check the current Slack docs for any restrictions on non-Marketplace apps (for example rate-limit tiers on conversation history methods). Daisy does not call the history methods, because it keeps what it posts in `chat_outbound_messages`.

## Part 2: Test in Daisy's own workspace

1. Generate an install link for a test hotel (3.1) and open it while signed in to Daisy's own Slack workspace. Approve the install.
2. Create a test channel, for example `#daisy-test`, and invite the bot: `/invite @Daisy`. The bot posts a welcome message with the channel ID.
3. Put that channel ID into the test hotel's three chat ID columns and set `notification_type` to `slack` (3.4).
4. Check each flow:
   - A new escalation is posted.
   - A thread reply to the escalation reaches the guest by SMS.
   - A reaction from the hotel's `allowed_emojis` marks the escalation DONE.
   - A reply to a transcript message produces the "Confirm your message" prompt with buttons (needs `enable_manager_barge_in`), and clicking a button sends the SMS and updates the message.
   - `@Daisy link` returns the channel ID.
5. Uninstall the app from the workspace and check that the hotel's `slack_configuration` is marked disabled (`app_uninstalled`).
6. Check the request log for any 401 (signature) or 5xx from `/webhook/slack/*`.

## Part 3: Onboarding a hotel

### 3.1 Daisy side: create the install link

Only Daisy staff can create a link. It is signed, tied to one hotel and expires, so nobody can install into a hotel they were not given a link for.

```bash
curl -X POST https://<our-domain>/internal/slack/install-link \
  -H "x-api-key: <internal api key>" \
  -H "Content-Type: application/json" \
  -d '{"hotelId":"<hotel uuid>"}'
```

The response holds the `url` and when it expires. Send the `url` to the hotel's Slack workspace admin (or whoever is allowed to install apps).

### 3.2 Hotel side: install the app

1. The person opens the link and signs in to **the hotel's** workspace.
2. They review the permissions and choose **Allow**.
3. If the workspace requires app approval, the request goes to their Slack admins, and the install completes only after approval.
4. They land on the success page. In Daisy, `hotel_configurations.slack_configuration` now holds the encrypted token, workspace ID and name.

If the workspace already had the app installed for another Daisy hotel (a chain with one workspace), repeat 3.1 and 3.2 for each hotel. Each hotel keeps its own copy of the token.

### 3.3 Hotel side: pick channels and invite the bot

1. Create or pick the channels for escalations, alerts and transcripts. One channel for all three is fine. Public and private channels both work.
2. In each channel, run `/invite @Daisy` (or channel name, Integrations, Add apps). The bot cannot post to or read a channel it has not been invited to.
3. On joining, the bot posts a message with the channel ID. It is also at the bottom of the channel details (open the channel name, About).

### 3.4 Daisy side: configure the hotel

1. Put the channel IDs into `telegram_check_in_group_id`, `telegram_alerts_group_id` and `telegram_transcript_group_id` through the existing hotel update API.
2. Set `notification_type` to `slack`.
3. Set the hotel's `escalation_report_configuration.allowed_emojis` to the emoji the hotel will use for "done", for example `["✅"]`. Slack reaction names map to Unicode emoji: `:white_check_mark:` is ✅, `:+1:` is 👍, `:heart:` is ❤️, `:eyes:` is 👀, `:ok_hand:` is 👌, `:raised_hands:` is 🙌, `:100:` is 💯, `:tada:` is 🎉. Skin tone modifiers are ignored.
4. If transcript replies are wanted, make sure `enable_manager_barge_in` is true for the hotel.
5. Send a test escalation. Reply in the thread, then react with the "done" emoji and confirm the escalation moves to DONE.

### 3.5 Rollback

Set `notification_type` back to `telegram` or `teams`. The chat ID columns hold one provider's IDs at a time, so write the previous IDs down before overwriting them. Removing the Slack install is separate: uninstalling the app (or `tokens_revoked`) only marks `slack_configuration` as disabled, it does not touch `notification_type`.

## Part 4: Operating it

### Revocations and uninstalls

- `app_uninstalled` and `tokens_revoked` arrive with the workspace ID only. Daisy finds every hotel with that `slack_configuration.teamId`, sets `disabledAt` and clears the cached token.
- A hotel with a disabled install has its sends fail with a clear error and a `slack.message.send_failed` KPI. To fix it, generate a new install link (3.1) and have the hotel reinstall. A fresh install clears `disabledAt`.
- If Slack answers `invalid_auth`, `token_revoked` or `account_inactive` to a send, Daisy also marks the install disabled.

### Changing scopes or events

Adding a scope in the app settings requires each hotel to reinstall (new install link per hotel) before the new permission applies. Adding an event subscription needs a reinstall only when the event requires a scope the hotels have not granted yet; if their install already has the scope, Slack applies the subscription immediately. Change the manifest in this file at the same time.

### Rotating the signing secret or client secret

Rotate in the Slack app settings, update the secret in each environment, then deploy. Requests signed with the old signing secret fail with 401 until the deploy is done.

### Troubleshooting

| Symptom | Likely cause |
|---------|--------------|
| Events URL shows "Your URL didn't respond with the value of the challenge" | Route not deployed, or `SLACK_APP_SIGNING_SECRET` missing (503) or wrong (401) |
| 401 in the logs for `/webhook/slack/*` | Signing secret mismatch, a proxy changing the body, or a clock more than 5 minutes off |
| Send fails with `not_in_channel` | The bot was not invited to the channel (`/invite @Daisy`) |
| Send fails with `channel_not_found` | Wrong channel ID, or a private channel the bot is not in |
| Send fails with `is_archived` | The channel was archived |
| Send fails with `invalid_auth` / `token_revoked` | The hotel removed the app. Reinstall with a new link |
| Buttons show a warning triangle | The Interactivity URL did not answer 200 within 3 seconds, or is wrong |
| Replies in the channel do nothing | Bot not in the channel, `message.channels` / `message.groups` event not subscribed, or the channel ID is not one of the hotel's three columns |
| A reply was applied twice | Slack retried because the answer was slow. Daisy ignores retries (`X-Slack-Retry-Num`); check for slow responses |
| Reaction ignored | The emoji is not in `allowed_emojis`, or the reaction was on a message Daisy did not post |

## Checklist for the hotel call

### Workspace
- Do they use Slack today? Which plan (free, Pro, Business+, Enterprise Grid)?
- Workspace name and URL.
- Is it an Enterprise Grid org? The app installs per workspace in the first version, not org-wide.
- Is it commercial Slack? GovSlack is not supported.

### Admin and policy
- Who is the Slack workspace owner or admin?
- Can members install apps, or must an admin approve every app? How long does approval take?
- Is there a security review for third-party apps?

### Where messages go
- Which channel for escalations and daily reports, which for alerts (payments and PMS), which for transcripts? One channel for all is fine.
- Public or private? Both work, but the bot must be invited.
- Will they create the channels before the install?
- Should Dextr keep a copy in Telegram (temporary, e.g. during go-live)? Set the env var `SLACK_TELEGRAM_MIRROR` to a JSON object `{ "<Slack channel ID>": "<Telegram chat ID>" }` and redeploy. Every message Daisy posts to a listed channel is then also sent to the Telegram chat as plain text (no buttons, no threads, edits not copied); a failed copy never affects Slack. Remove the variable to stop.

### Who is involved
- Who should reply to escalations, react and click buttons? They must be members of the channel.
- Who can run `/invite @Daisy` in those channels?

### Notifications
- Do they want specific people mentioned on new escalations? That needs user IDs and is not part of the first version.
- Slack only notifies people for a bot post if they mention them or the channel is not muted.

### Reactions
- Which emoji means "done"? We store it as Unicode in `allowed_emojis` (for example ✅ for `:white_check_mark:`).

### Compliance
- Message retention, DLP policies, or export rules.
- Is it acceptable to put guest phone numbers and call transcripts in Slack?

### Network
- No firewall change is needed on their side. Slack calls our endpoints, so they do not need to allow-list anything. We call `slack.com`.

### Testing
- A test channel and a named person for a live test (send an escalation, reply, react).
