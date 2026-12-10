process.env.STAYNTOUCH_BASE_URL = 'https://api.stayntouch.test/connect';
process.env.STAYNTOUCH_AUTH_URL = 'https://auth.stayntouch.test';

import { StayntouchConfigurationError } from '@/stayntouch/errors';
import { STAYNTOUCH_INSTANCES } from '../instances';
import { resolveStayntouchUrls } from '../resolveInstance';

describe('resolveStayntouchUrls', () => {
  it('returns US1 URLs for instance key "us1"', () => {
    const result = resolveStayntouchUrls('us1');
    expect(result).toEqual(STAYNTOUCH_INSTANCES.us1);
  });

  it('returns US2 URLs for instance key "us2"', () => {
    const result = resolveStayntouchUrls('us2');
    expect(result).toEqual(STAYNTOUCH_INSTANCES.us2);
  });

  it('returns EU1 URLs for instance key "eu1"', () => {
    const result = resolveStayntouchUrls('eu1');
    expect(result).toEqual(STAYNTOUCH_INSTANCES.eu1);
  });

  it('is case-insensitive', () => {
    expect(resolveStayntouchUrls('US1')).toEqual(STAYNTOUCH_INSTANCES.us1);
    expect(resolveStayntouchUrls('Eu1')).toEqual(STAYNTOUCH_INSTANCES.eu1);
  });

  it('throws StayntouchConfigurationError for unknown instance key', () => {
    expect(() => resolveStayntouchUrls('ap1')).toThrow(
      StayntouchConfigurationError,
    );
    expect(() => resolveStayntouchUrls('ap1')).toThrow(
      /Unknown Stayntouch instance "ap1".*Known instances: us1, us2, eu1/,
    );
  });

  it('falls back to env vars when instance key is undefined', () => {
    const result = resolveStayntouchUrls(undefined);
    expect(result).toEqual({
      baseUrl: 'https://api.stayntouch.test/connect',
      authUrl: 'https://auth.stayntouch.test',
    });
  });

  it('falls back to env vars when instance key is empty string', () => {
    const result = resolveStayntouchUrls('');
    expect(result).toEqual({
      baseUrl: 'https://api.stayntouch.test/connect',
      authUrl: 'https://auth.stayntouch.test',
    });
  });
});
