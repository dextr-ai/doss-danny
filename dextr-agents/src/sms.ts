// Sends a text through Twilio's REST API.

export type SmsCreds = { accountSid: string; authToken: string; from: string };

export function smsCredsFromEnv(env = process.env): SmsCreds | null {
  const { TWILIO_ACCOUNT_SID: accountSid, TWILIO_AUTH_TOKEN: authToken, TWILIO_PHONE_NUMBER: from } = env;
  return accountSid && authToken && from ? { accountSid, authToken, from } : null;
}

export async function sendSms(creds: SmsCreds, to: string, body: string): Promise<{ sid: string }> {
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${creds.accountSid}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ To: to, From: creds.from, Body: body }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json()) as { sid?: string; message?: string };
  if (!res.ok || !json.sid) throw new Error(`Twilio ${res.status}: ${json.message ?? 'unknown error'}`);
  return { sid: json.sid };
}
