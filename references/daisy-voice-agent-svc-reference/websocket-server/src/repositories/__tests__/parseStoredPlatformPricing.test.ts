import { InvalidStoredDataError } from '../../errors/InvalidStoredDataError';
import { parseStoredPlatformPricing } from '../ReservationRepository';

describe('parseStoredPlatformPricing', () => {
  it('returns a value the driver already parsed', () => {
    expect(
      parseStoredPlatformPricing({ pet_fee_incl_tax: 22.5 }, 'q-1'),
    ).toEqual({ pet_fee_incl_tax: 22.5 });
  });

  it('returns null for a missing value', () => {
    expect(parseStoredPlatformPricing(null, 'q-1')).toBeNull();
    expect(parseStoredPlatformPricing(undefined, 'q-1')).toBeNull();
  });

  it('parses and validates a JSON string', () => {
    expect(
      parseStoredPlatformPricing('{"pet_fee_incl_tax":22.5}', 'q-1'),
    ).toEqual({ pet_fee_incl_tax: 22.5 });
  });

  it('raises InvalidStoredDataError for invalid JSON', () => {
    expect(() => parseStoredPlatformPricing('{not json', 'q-1')).toThrow(
      new InvalidStoredDataError(
        'Quote q-1 has platform_pricing that is not valid JSON',
      ),
    );
  });

  it.each(['[1,2]', '42', '"text"'])(
    'raises InvalidStoredDataError for JSON that is not an object: %s',
    (value) => {
      expect(() => parseStoredPlatformPricing(value, 'q-1')).toThrow(
        InvalidStoredDataError,
      );
    },
  );

  it('raises InvalidStoredDataError for an object of the wrong shape', () => {
    expect(() =>
      parseStoredPlatformPricing('{"pet_fee_incl_tax":"lots"}', 'q-1'),
    ).toThrow(/Quote q-1 has invalid platform_pricing/);
  });
});
