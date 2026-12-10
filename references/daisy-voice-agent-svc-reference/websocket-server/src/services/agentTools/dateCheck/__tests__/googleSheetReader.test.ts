import { parseServiceAccount, SheetAccessError } from '../googleSheetReader';

describe('parseServiceAccount', () => {
  const key = JSON.stringify({
    client_email: 'dextr-bot@example.iam.gserviceaccount.com',
    private_key:
      '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n',
  });

  it('reads the key as pasted into an env file, with or without wrapping quotes', () => {
    for (const raw of [key, `'${key}'`, `"${key}"`, ` ${key}\n`]) {
      expect(parseServiceAccount(raw).client_email).toBe(
        'dextr-bot@example.iam.gserviceaccount.com',
      );
    }
  });

  it('rejects a value that is not a service-account key', () => {
    for (const raw of ['not json', '{"client_email":"x"}']) {
      expect(() => parseServiceAccount(raw)).toThrow(SheetAccessError);
    }
  });
});
