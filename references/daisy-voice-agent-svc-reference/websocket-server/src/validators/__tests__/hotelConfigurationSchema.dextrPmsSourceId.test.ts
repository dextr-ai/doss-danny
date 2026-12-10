/* global describe, expect, it */
import { hotelConfigurationSchema } from '@/validators/hotelConfigurationSchema';

function validate(body: Record<string, unknown>, isUpdate: boolean) {
  return hotelConfigurationSchema.validate(body, {
    context: { isUpdate },
    abortEarly: false,
    stripUnknown: true,
  });
}

describe('hotelConfigurationSchema dextr_pms_source_id', () => {
  it.each([
    ['Cloudbeds primary source', 's-3'],
    ['Cloudbeds third-party source', 'ss-12345-0'],
    ['StayNTouch source code', 'AI Voice'],
    ['plain string', 'Telephone'],
  ])('accepts %s (%j) on an update', (_label, sourceId) => {
    const { error, value } = validate({ dextr_pms_source_id: sourceId }, true);

    expect(error).toBeUndefined();
    expect(value).toEqual({ dextr_pms_source_id: sourceId });
  });

  it('keeps it on a create too', () => {
    const { error, value } = validate(
      { hotel_id: 'hotel-1', dextr_pms_source_id: 'AI Voice' },
      false,
    );

    expect(error).toBeUndefined();
    expect(value).toEqual({
      hotel_id: 'hotel-1',
      dextr_pms_source_id: 'AI Voice',
    });
  });

  it('trims it, and accepts null to clear it', () => {
    expect(validate({ dextr_pms_source_id: ' AI Voice ' }, true).value).toEqual(
      {
        dextr_pms_source_id: 'AI Voice',
      },
    );
    const cleared = validate({ dextr_pms_source_id: null }, true);
    expect(cleared.error).toBeUndefined();
    expect(cleared.value).toEqual({ dextr_pms_source_id: null });
  });

  it('leaves it out when not sent', () => {
    expect(validate({}, true).value).toEqual({});
  });

  it.each([
    ['a blank value', '  ', 'dextr_pms_source_id cannot be empty'],
    ['a number', 3, 'dextr_pms_source_id must be a string'],
  ])('rejects %s', (_case, sourceId, message) => {
    const { error } = validate({ dextr_pms_source_id: sourceId }, true);

    expect(error?.message).toContain(message);
  });
});
