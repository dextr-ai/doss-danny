/* global beforeEach, describe, expect, it, jest */
import { AlfredService } from '@/services/alfred/alfredService';
import { AxiosInstance } from 'axios';

const baseCustomer = {
  id: 'cust-1',
  first_name: 'Jane',
  last_name: 'Doe',
  email: 'jane@example.com',
  phone_number: '8285550123',
  country_code: '+1',
  room_number: '101',
  room_type: 'King',
  external_partner_doorcode: '1234',
  checkin_time: null,
  checkout_time: null,
  expected_checkin_time: '2026-12-05T20:00:00Z',
  expected_checkout_time: '2026-12-07T16:00:00Z',
};

describe('AlfredService.getReservationDetailsByExternalPartner', () => {
  let mockClient: { get: jest.Mock };
  let service: AlfredService;

  beforeEach(() => {
    mockClient = { get: jest.fn() };
    service = new AlfredService(mockClient as unknown as AxiosInstance);
  });

  it.each(['ACTIVE', 'CANCELLED', 'NO_SHOW'] as const)(
    'returns reservationStatus %s from an external partner lookup',
    async (status) => {
      mockClient.get.mockResolvedValue({
        data: { ...baseCustomer, reservation_status: status },
      });

      const result = await service.getReservationDetailsByExternalPartner({
        externalPartnerId: 'RES-1',
        tenantId: 'tenant-1',
      });

      expect(result).toMatchObject({ reservationStatus: status });
    },
  );

  it('returns reservationStatus for every match of a last-name lookup', async () => {
    mockClient.get.mockResolvedValue({
      data: [
        { ...baseCustomer, reservation_status: 'CANCELLED' },
        { ...baseCustomer, id: 'cust-2', reservation_status: 'ACTIVE' },
      ],
    });

    const result = await service.getReservationDetailsByExternalPartner({
      lastName: 'Doe',
      checkoutDate: '2026-12-07',
      tenantId: 'tenant-1',
    });

    expect(
      (result as { reservationStatus: string | null }[]).map(
        (r) => r.reservationStatus,
      ),
    ).toEqual(['CANCELLED', 'ACTIVE']);
  });

  it('returns null when an older Alfred sends no status', async () => {
    mockClient.get.mockResolvedValue({ data: baseCustomer });

    const result = await service.getReservationDetailsByExternalPartner({
      externalPartnerId: 'RES-1',
      tenantId: 'tenant-1',
    });

    expect(result).toMatchObject({ reservationStatus: null });
  });
});
