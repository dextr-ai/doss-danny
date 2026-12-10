import { Hotel } from '@/models/Hotel';
import { ChannelService } from '@/services/channel/channelService';
import {
  checkInSummaryRecipient,
  GuestCheckinSummaryService,
} from '@/services/guestCheckinSummaryService/GuestCheckinSummaryService';
import { HotelService } from '@/services/hotel/hotelService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { NotificationType } from '@/services/notification/notificationType';
import { RoomReservationService } from '@/services/roomReservation/roomReservationService';
import { CheckInMessageAction } from '@/types/enums';

describe('checkInSummaryRecipient', () => {
  const channel = { check_in_group_id: '-100123' };

  it("uses an email hotel's own check-in addresses, not the stale channel row", () => {
    expect(
      checkInSummaryRecipient(
        {
          notification_type: NotificationType.EMAIL,
          telegram_check_in_group_id: 'frontdesk@hotel.test',
        },
        channel,
      ),
    ).toBe('frontdesk@hotel.test');
  });

  it('uses the channel row for chat hotels', () => {
    expect(
      checkInSummaryRecipient(
        {
          notification_type: NotificationType.TELEGRAM,
          telegram_check_in_group_id: '-100999',
        },
        channel,
      ),
    ).toBe('-100123');
    expect(
      checkInSummaryRecipient({ telegram_check_in_group_id: '-1' }, null),
    ).toBeNull();
  });
});

describe('GuestCheckinSummaryService.updateSummary', () => {
  it('sends nothing for an email hotel: an email cannot be deleted and re-sent', async () => {
    const getChatService = jest.fn();
    const getHotelConfigurationByHotelId = jest.fn();
    const service = new GuestCheckinSummaryService(
      {
        getHotelById: jest.fn().mockResolvedValue({
          id: 'hotel-1',
          notification_type: NotificationType.EMAIL,
        } as Hotel),
      } as unknown as HotelService,
      {
        getHotelConfigurationByHotelId,
      } as unknown as HotelConfigurationService,
      {} as ChannelService,
      {} as RoomReservationService,
      { getChatService },
    );

    await expect(
      service.updateSummary('hotel-1', CheckInMessageAction.CREATE),
    ).resolves.toBeNull();
    expect(getChatService).not.toHaveBeenCalled();
    expect(getHotelConfigurationByHotelId).not.toHaveBeenCalled();
  });
});
