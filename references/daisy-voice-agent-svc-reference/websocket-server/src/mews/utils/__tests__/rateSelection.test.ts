import { MewsRate } from '@/mews/types';
import {
  findRateByCode,
  pickFallbackRate,
  selectQuoteRate,
} from '@/mews/utils/rateSelection';

function buildRate(overrides: Partial<MewsRate>): MewsRate {
  return {
    Id: 'rate',
    ServiceId: 'service-stay',
    IsActive: true,
    IsEnabled: true,
    IsPublic: true,
    IsDefault: false,
    ...overrides,
  } as MewsRate;
}

const NON_REFUNDABLE = buildRate({ Id: 'rate-nonref-uuid', ShortName: 'NE' });
const FLEXIBLE = buildRate({
  Id: 'rate-flex-uuid',
  ShortName: 'FF',
  IsDefault: true,
});
const PRIVATE_RATE = buildRate({
  Id: 'rate-private-uuid',
  ShortName: 'OTA',
  IsPublic: false,
});

describe('findRateByCode', () => {
  const rates = [NON_REFUNDABLE, PRIVATE_RATE, FLEXIBLE];

  it('matches a ShortName case-insensitively', () => {
    expect(findRateByCode(rates, 'ne')).toBe(NON_REFUNDABLE);
  });

  it('matches the rate id handed back as a persisted rate_code', () => {
    expect(findRateByCode(rates, 'RATE-PRIVATE-UUID')).toBe(PRIVATE_RATE);
  });

  it('matches an ExternalIdentifier', () => {
    const external = buildRate({ Id: 'rate-ext', ExternalIdentifier: 'EXT-1' });
    expect(findRateByCode([NON_REFUNDABLE, external], 'ext-1')).toBe(external);
  });

  it('returns undefined for an unknown code', () => {
    expect(findRateByCode(rates, 'ZZZ')).toBeUndefined();
  });

  it('does not match a missing ShortName or ExternalIdentifier', () => {
    const bare = buildRate({ Id: 'rate-bare', ShortName: null });
    expect(findRateByCode([bare], 'null')).toBeUndefined();
  });
});

describe('pickFallbackRate', () => {
  it('prefers the default public rate over an earlier public rate', () => {
    expect(pickFallbackRate([NON_REFUNDABLE, FLEXIBLE])).toBe(FLEXIBLE);
  });

  it('ignores a default rate that is not public', () => {
    const privateDefault = buildRate({
      Id: 'rate-private-default',
      IsPublic: false,
      IsDefault: true,
    });
    expect(pickFallbackRate([privateDefault, NON_REFUNDABLE])).toBe(
      NON_REFUNDABLE,
    );
  });

  it('falls back to the first public rate when none is the default', () => {
    expect(pickFallbackRate([PRIVATE_RATE, NON_REFUNDABLE])).toBe(
      NON_REFUNDABLE,
    );
  });

  it('falls back to the first rate when none is public', () => {
    expect(pickFallbackRate([PRIVATE_RATE])).toBe(PRIVATE_RATE);
  });

  it('returns undefined when there are no rates', () => {
    expect(pickFallbackRate([])).toBeUndefined();
  });
});

describe('selectQuoteRate', () => {
  const rates = [NON_REFUNDABLE, PRIVATE_RATE, FLEXIBLE];

  it('uses the requested rate when it matches', () => {
    expect(selectQuoteRate(rates, 'NE')).toBe(NON_REFUNDABLE);
  });

  it('falls back to the default rate when no code is requested', () => {
    expect(selectQuoteRate(rates)).toBe(FLEXIBLE);
  });

  it('falls back to the default rate for an unknown code', () => {
    expect(selectQuoteRate(rates, 'ZZZ')).toBe(FLEXIBLE);
  });
});
