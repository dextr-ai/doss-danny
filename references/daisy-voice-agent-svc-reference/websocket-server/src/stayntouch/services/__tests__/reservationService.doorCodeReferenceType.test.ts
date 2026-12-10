/* global beforeEach, describe, expect, it, jest, require */
// STAYNTOUCH_DOOR_CODE_REFERENCE_TYPE picks the external reference type that holds the door PIN.
process.env.STAYNTOUCH_BASE_URL = 'https://api.stayntouch.test/connect';
process.env.STAYNTOUCH_DOOR_CODE_REFERENCE_TYPE = '  GATE_PIN  ';

const mockGetExternalReferences = jest.fn();
jest.mock('@/stayntouch/client/StayntouchClient', () => ({
  StayntouchClient: jest.fn(() => ({
    getReservationExternalReferences: mockGetExternalReferences,
  })),
}));

import config from '@/config';
import { Hotel } from '@/models/Hotel';
import { StayntouchReservationService } from '@/stayntouch/services/reservationService';

const ref = (type: string, value: string, primary = true) => ({
  type,
  value,
  description: type,
  interface: null,
  primary,
});
const hotel = {
  id: 'h',
  business_id: '547',
  timezone: 'America/New_York',
} as unknown as Hotel;

describe('door code reference type from env', () => {
  const service = new StayntouchReservationService(
    'h',
    {} as never,
    {} as never,
  );
  beforeEach(() => mockGetExternalReferences.mockReset());

  it('reads the trimmed env value into config', () => {
    expect(config.STAYNTOUCH_DOOR_CODE_REFERENCE_TYPE).toBe('GATE_PIN');
  });

  it('uses the env type, not ROOM_PIN', async () => {
    mockGetExternalReferences.mockResolvedValue({
      external_references: [ref('ROOM_PIN', '1111'), ref('GATE_PIN', '2222')],
    });
    await expect(service.resolveDoorCode(hotel, '10')).resolves.toBe('2222');
  });

  it('returns null when only ROOM_PIN exists', async () => {
    mockGetExternalReferences.mockResolvedValue({
      external_references: [ref('ROOM_PIN', '1111')],
    });
    await expect(service.resolveDoorCode(hotel, '10')).resolves.toBeNull();
  });
});

describe('fallback when env is blank/unset', () => {
  it.each([[undefined], [''], ['   ']])('env=%p -> ROOM_PIN', (value) => {
    jest.isolateModules(() => {
      if (value === undefined)
        delete process.env.STAYNTOUCH_DOOR_CODE_REFERENCE_TYPE;
      else process.env.STAYNTOUCH_DOOR_CODE_REFERENCE_TYPE = value;
      const fresh = require('@/config').default;
      expect(fresh.STAYNTOUCH_DOOR_CODE_REFERENCE_TYPE).toBe('ROOM_PIN');
    });
  });
});
