import { BadRequestError } from '@/errors/BadRequestError';
import { Hotel } from '@/models/Hotel';
import { HotelConfigurationRepository } from '@/repositories/HotelConfigurationRepository';
import { HotelRepository } from '@/repositories/HotelRepository';
import { HotelService } from '@/services/hotel/hotelService';
import { NotificationType } from '@/services/notification/notificationType';

const HOTEL_ID = '11111111-1111-1111-1111-111111111111';

function createService(stored: Partial<Hotel> | null) {
  const hotelRepository = {
    findById: jest
      .fn()
      .mockResolvedValue(stored && ({ id: HOTEL_ID, ...stored } as Hotel)),
    update: jest
      .fn()
      .mockImplementation(async (_id, data) => ({ id: HOTEL_ID, ...data })),
  };
  const service = new HotelService(
    hotelRepository as unknown as HotelRepository,
    {} as HotelConfigurationRepository,
  );
  return { service, hotelRepository };
}

const TELEGRAM_HOTEL: Partial<Hotel> = {
  notification_type: NotificationType.TELEGRAM,
  telegram_check_in_group_id: '-100111',
  telegram_alerts_group_id: '-100222',
};

describe('HotelService.updateHotel email destinations', () => {
  it('refuses switching to email while the stored columns still hold chat ids', async () => {
    const { service, hotelRepository } = createService(TELEGRAM_HOTEL);

    await expect(
      service.updateHotel(HOTEL_ID, {
        notification_type: NotificationType.EMAIL,
      }),
    ).rejects.toThrow(BadRequestError);
    expect(hotelRepository.update).not.toHaveBeenCalled();
  });

  it('refuses a bad address sent alone to a hotel already on email', async () => {
    const { service, hotelRepository } = createService({
      notification_type: NotificationType.EMAIL,
      telegram_check_in_group_id: 'frontdesk@hotel.test',
    });

    await expect(
      service.updateHotel(HOTEL_ID, {
        telegram_alerts_group_id: 'not-an-email',
      }),
    ).rejects.toThrow(
      'telegram_alerts_group_id must be an email address or a comma-separated list of them when notification_type is email',
    );
    expect(hotelRepository.update).not.toHaveBeenCalled();
  });

  it('saves a switch to email that brings its addresses', async () => {
    const { service, hotelRepository } = createService(TELEGRAM_HOTEL);
    const data: Partial<Hotel> = {
      notification_type: NotificationType.EMAIL,
      telegram_check_in_group_id: 'frontdesk@hotel.test',
      telegram_alerts_group_id: 'frontdesk@hotel.test, gm@hotel.test',
    };

    await service.updateHotel(HOTEL_ID, data);

    expect(hotelRepository.update).toHaveBeenCalledWith(HOTEL_ID, data);
  });

  it('does not load the hotel for updates that leave the chat alone', async () => {
    const { service, hotelRepository } = createService(TELEGRAM_HOTEL);

    await service.updateHotel(HOTEL_ID, { name: 'Renamed' });

    expect(hotelRepository.findById).not.toHaveBeenCalled();
    expect(hotelRepository.update).toHaveBeenCalled();
  });

  it('keeps the not-found error for an unknown hotel', async () => {
    const { service } = createService(null);

    await expect(
      service.updateHotel(HOTEL_ID, {
        notification_type: NotificationType.EMAIL,
      }),
    ).rejects.toThrow(`No hotel found with ID: ${HOTEL_ID}`);
  });
});
