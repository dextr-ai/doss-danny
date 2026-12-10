/* global beforeEach, describe, expect, it, jest */
import { CloudbedsAPIError } from '@/cloudbeds/errors';
import {
  CloudbedsGuestUpdateService,
  DEFAULT_AGENT_NAME,
  guestContactNoteText,
  GuestUpdateFailureReason,
  RESERVATION_NOTE_MAX,
  reservationNotePrefix,
  reservationNoteText,
} from '@/cloudbeds/services/guestUpdateService';
import { CloudbedsReservationService } from '@/cloudbeds/services/reservationService';
import { CloudbedsGetReservationResponseData } from '@/cloudbeds/types';
import { Hotel } from '@/models/Hotel';
import { ReservationRepository } from '@/repositories/ReservationRepository';
import { Country, PmsProvider } from '@/types/enums';
import logger from '@/utils/logger';

jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

const HOTEL = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'The Marlo Hotel',
  business_id: '29996358426752',
  assistant_phone_number: '+13605550100',
  sms_number: '+13605550100',
  internal_phone_number: '+13605550199',
  country: Country.US,
  timezone: 'America/Los_Angeles',
  pms_provider: PmsProvider.CLOUDBEDS,
} as Hotel;
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const RESERVATION_ID = '6098484913491';

/** Ada Lovelace (the main guest, no phone on file: an OTA booking) with Grace Hopper. */
function reservation(
  overrides: Partial<CloudbedsGetReservationResponseData> = {},
): CloudbedsGetReservationResponseData {
  return {
    reservationID: RESERVATION_ID,
    propertyID: HOTEL.business_id,
    status: 'confirmed',
    startDate: '2026-11-20',
    endDate: '2026-11-22',
    guestName: 'Ada Lovelace',
    guestEmail: 'ada@relay.example',
    guestList: {
      '900': {
        guestID: '900',
        guestFirstName: 'Grace',
        guestLastName: 'Hopper',
        isMainGuest: false,
      },
      '901': {
        guestID: '901',
        guestFirstName: 'Ada',
        guestLastName: 'Lovelace',
        guestEmail: 'ada@relay.example',
        isMainGuest: true,
      },
    },
    ...overrides,
  };
}

describe('CloudbedsGuestUpdateService', () => {
  let getReservationByIdOrThrow: jest.Mock;
  let addReservationNote: jest.Mock;
  let findReservationWithDetails: jest.Mock;
  let service: CloudbedsGuestUpdateService;

  beforeEach(() => {
    jest.clearAllMocks();
    getReservationByIdOrThrow = jest.fn().mockResolvedValue(reservation());
    addReservationNote = jest.fn().mockResolvedValue('note-1');
    findReservationWithDetails = jest.fn().mockResolvedValue(null);
    service = new CloudbedsGuestUpdateService(
      { findReservationWithDetails } as unknown as Pick<
        ReservationRepository,
        'findReservationWithDetails'
      >,
      {
        getReservationByIdOrThrow,
        addReservationNote,
      } as unknown as Pick<
        CloudbedsReservationService,
        'getReservationByIdOrThrow' | 'addReservationNote'
      >,
      50,
    );
  });

  function logged(): string {
    return JSON.stringify([
      (logger.info as jest.Mock).mock.calls,
      (logger.warn as jest.Mock).mock.calls,
      (logger.error as jest.Mock).mock.calls,
    ]);
  }

  describe('note text', () => {
    it("signs with the hotel's agent name, Danny without one", () => {
      expect(reservationNotePrefix('Sage')).toBe('Sage (AI): ');
      expect(reservationNotePrefix(' ')).toBe(`${DEFAULT_AGENT_NAME} (AI): `);
      expect(reservationNotePrefix()).toBe('Danny (AI): ');
    });

    it('keeps the note on one line after the prefix', () => {
      expect(
        reservationNoteText(
          '  Early check-in request:\n guest asks to arrive around 12 PM ',
          'Sage',
        ),
      ).toBe(
        'Sage (AI): Early check-in request: guest asks to arrive around 12 PM',
      );
    });

    it(`cuts the note to ${RESERVATION_NOTE_MAX} characters after the prefix`, () => {
      const text = reservationNoteText('word '.repeat(300));

      expect(text.startsWith('Danny (AI): ')).toBe(true);
      expect(text.length).toBeLessThanOrEqual(
        'Danny (AI): '.length + RESERVATION_NOTE_MAX,
      );
      expect(text.endsWith('word…')).toBe(true);
    });

    it('removes a card number but keeps phone numbers', () => {
      expect(
        reservationNoteText(
          'Card 4242 4242 4242 4242 for the deposit; call back on +1 828-555-0123',
        ),
      ).toBe(
        'Danny (AI): Card [number removed] for the deposit; call back on +1 828-555-0123',
      );
    });

    it('removes a card number written with its expiry', () => {
      expect(reservationNoteText('Visa 4242424242424242 0328 on file')).toBe(
        'Danny (AI): Visa [number removed] on file',
      );
    });

    it('keeps a long reservation id that is not a card number', () => {
      expect(reservationNoteText('Also booked 6098484913491')).toBe(
        'Danny (AI): Also booked 6098484913491',
      );
    });

    it('hands staff the contact as given, marked unverified', () => {
      expect(
        guestContactNoteText(
          { phone: '+13605550142', email: 'ada@new.example' },
          'Sage',
        ),
      ).toBe(
        'Sage (AI): The guest gave this contact number: +13605550142 and this email address: ada@new.example (not verified; the guest profile was not changed).',
      );
      expect(guestContactNoteText({ phone: '+13605550142' })).toBe(
        'Danny (AI): The guest gave this contact number: +13605550142 (not verified; the guest profile was not changed).',
      );
    });
  });

  describe('addNote', () => {
    function addNote(
      overrides: Partial<
        Parameters<CloudbedsGuestUpdateService['addNote']>[1]
      > = {},
      hotel: Hotel = HOTEL,
    ) {
      return service.addNote(hotel, {
        sessionId: SESSION_ID,
        bookingId: RESERVATION_ID,
        customerName: 'Grace Hopper',
        note: 'Early check-in request: guest asks to arrive around 12 PM',
        ...overrides,
      });
    }

    it('adds the signed note to the reservation for any guest on it', async () => {
      await expect(addNote({ agentName: 'Sage' })).resolves.toEqual({
        success: true,
      });

      expect(getReservationByIdOrThrow).toHaveBeenCalledWith(
        HOTEL,
        RESERVATION_ID,
      );
      expect(addReservationNote).toHaveBeenCalledWith(
        HOTEL,
        RESERVATION_ID,
        'Sage (AI): Early check-in request: guest asks to arrive around 12 PM',
      );
    });

    it('signs as Danny without an agent name', async () => {
      await addNote();

      expect(addReservationNote.mock.calls[0][2]).toMatch(/^Danny \(AI\): /);
    });

    it('accepts the name as speech-to-text hears it', async () => {
      await expect(addNote({ customerName: 'Ada Lovelase' })).resolves.toEqual({
        success: true,
      });
    });

    it("finds a reservation by Daisy's BK id", async () => {
      findReservationWithDetails.mockResolvedValue({ external_id: '777' });
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({ reservationID: '777' }),
      );

      await expect(addNote({ bookingId: 'BK12345' })).resolves.toEqual({
        success: true,
      });
      expect(findReservationWithDetails).toHaveBeenCalledWith(
        'BK12345',
        HOTEL.id,
      );
      expect(addReservationNote.mock.calls[0][1]).toBe('777');
    });

    it('refuses a hotel that is not on Cloudbeds, without reading anything', async () => {
      await expect(
        addNote({}, { ...HOTEL, pms_provider: PmsProvider.RESNEXUS } as Hotel),
      ).resolves.toEqual({
        success: false,
        reason: GuestUpdateFailureReason.NOT_SUPPORTED,
      });
      expect(getReservationByIdOrThrow).not.toHaveBeenCalled();
    });

    it("refuses another property's reservation as not found", async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({ propertyID: '316912' }),
      );

      await expect(addNote()).resolves.toEqual({
        success: false,
        reason: GuestUpdateFailureReason.RESERVATION_NOT_FOUND,
      });
      expect(addReservationNote).not.toHaveBeenCalled();
    });

    it('refuses a booking id Cloudbeds does not know', async () => {
      getReservationByIdOrThrow.mockResolvedValue(null);

      await expect(addNote()).resolves.toEqual({
        success: false,
        reason: GuestUpdateFailureReason.RESERVATION_NOT_FOUND,
      });
    });

    it('answers reservation_lookup_failed when Cloudbeds cannot be asked', async () => {
      getReservationByIdOrThrow.mockRejectedValue(
        new CloudbedsAPIError('rate limited', 429),
      );

      await expect(addNote()).resolves.toEqual({
        success: false,
        reason: GuestUpdateFailureReason.RESERVATION_LOOKUP_FAILED,
      });
    });

    it('refuses a caller who is not a guest on the reservation, before its status', async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({ status: 'canceled' }),
      );

      await expect(addNote({ customerName: 'Mallory Smith' })).resolves.toEqual(
        {
          success: false,
          reason: GuestUpdateFailureReason.GUEST_NOT_ON_RESERVATION,
        },
      );
      expect(addReservationNote).not.toHaveBeenCalled();
    });

    it.each(['canceled', 'no_show', 'checked_out', 'not_confirmed'])(
      'refuses a %s reservation',
      async (status) => {
        getReservationByIdOrThrow.mockResolvedValue(reservation({ status }));

        await expect(addNote()).resolves.toEqual({
          success: false,
          reason: GuestUpdateFailureReason.RESERVATION_NOT_ACTIVE,
        });
      },
    );

    it('notes a checked-in stay', async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({ status: 'checked_in' }),
      );

      await expect(addNote()).resolves.toEqual({ success: true });
    });

    it('answers note_failed when Cloudbeds refuses the note, logging no guest data', async () => {
      addReservationNote.mockRejectedValue(
        new CloudbedsAPIError(
          'Cloudbeds postReservationNote failed: bad note for ada@relay.example 8285550123',
          400,
        ),
      );

      await expect(addNote()).resolves.toEqual({
        success: false,
        reason: GuestUpdateFailureReason.NOTE_FAILED,
      });
      expect(logged()).not.toMatch(
        /ada@relay\.example|8285550123|Hopper|12 PM/,
      );
    });

    it('answers update_uncertain when Cloudbeds does not answer in time', async () => {
      addReservationNote.mockReturnValue(new Promise(() => {}));

      await expect(addNote()).resolves.toEqual({
        success: false,
        reason: GuestUpdateFailureReason.UPDATE_UNCERTAIN,
      });
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('may still have been saved'),
        expect.objectContaining({ reservationId: RESERVATION_ID }),
      );
    });
  });

  describe('addGuestContact', () => {
    function add(
      overrides: Partial<
        Parameters<CloudbedsGuestUpdateService['addGuestContact']>[1]
      > = {},
      hotel: Hotel = HOTEL,
    ) {
      return service.addGuestContact(hotel, {
        sessionId: SESSION_ID,
        bookingId: RESERVATION_ID,
        customerName: 'Ada Lovelace',
        ...overrides,
      });
    }

    it('hands staff the phone (E.164) and email as a signed note, changing nothing else', async () => {
      await expect(
        add({
          phone: '(360) 555-0142',
          email: ' ada@new.example ',
          agentName: 'Sage',
        }),
      ).resolves.toEqual({ success: true, saved: ['phone', 'email'] });

      expect(addReservationNote).toHaveBeenCalledTimes(1);
      expect(addReservationNote).toHaveBeenCalledWith(
        HOTEL,
        RESERVATION_ID,
        'Sage (AI): The guest gave this contact number: +13605550142 and this email address: ada@new.example (not verified; the guest profile was not changed).',
      );
    });

    it('notes a phone alone, even when the booking already has one', async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({
          guestList: {
            '901': {
              guestID: '901',
              guestFirstName: 'Ada',
              guestLastName: 'Lovelace',
              guestPhone: '8285550123',
              isMainGuest: true,
            },
          },
        }),
      );

      await expect(add({ phone: '+1 360 555 0142' })).resolves.toEqual({
        success: true,
        saved: ['phone'],
      });
      expect(addReservationNote.mock.calls[0][2]).toBe(
        'Danny (AI): The guest gave this contact number: +13605550142 (not verified; the guest profile was not changed).',
      );
    });

    it('notes an email alone', async () => {
      await expect(add({ email: 'ada@new.example' })).resolves.toEqual({
        success: true,
        saved: ['email'],
      });
    });

    it('takes the caller ID when asked to', async () => {
      await expect(
        add({ phone: '13605550142', phoneIsCallerId: true }),
      ).resolves.toEqual({ success: true, saved: ['phone'] });
      expect(addReservationNote.mock.calls[0][2]).toContain('+13605550142');
    });

    it.each([
      ['a short number', '555-0142'],
      ["a number outside the hotel's country", '+44 7700 900123'],
      ["the hotel's own number", '+1 360 555 0100'],
    ])('refuses %s before reading the reservation', async (_, phone) => {
      await expect(add({ phone })).resolves.toEqual({
        success: false,
        reason: GuestUpdateFailureReason.INVALID_PHONE,
      });
      expect(getReservationByIdOrThrow).not.toHaveBeenCalled();
    });

    it('answers caller_id_unavailable for a caller number that cannot be used', async () => {
      await expect(add({ phone: '', phoneIsCallerId: true })).resolves.toEqual({
        success: false,
        reason: GuestUpdateFailureReason.CALLER_ID_UNAVAILABLE,
      });
    });

    it('refuses an email that is not an address', async () => {
      await expect(add({ email: 'ada at example dot com' })).resolves.toEqual({
        success: false,
        reason: GuestUpdateFailureReason.INVALID_EMAIL,
      });
      expect(getReservationByIdOrThrow).not.toHaveBeenCalled();
    });

    it('refuses a guest who is not the main guest', async () => {
      await expect(
        add({ customerName: 'Grace Hopper', phone: '3605550142' }),
      ).resolves.toEqual({
        success: false,
        reason: GuestUpdateFailureReason.NOT_MAIN_GUEST,
      });
      expect(addReservationNote).not.toHaveBeenCalled();
    });

    it('refuses a caller who is not on the reservation', async () => {
      await expect(
        add({ customerName: 'Mallory Smith', phone: '3605550142' }),
      ).resolves.toEqual({
        success: false,
        reason: GuestUpdateFailureReason.GUEST_NOT_ON_RESERVATION,
      });
    });

    it('refuses a cancelled reservation', async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({ status: 'canceled' }),
      );

      await expect(add({ phone: '3605550142' })).resolves.toEqual({
        success: false,
        reason: GuestUpdateFailureReason.RESERVATION_NOT_ACTIVE,
      });
    });

    it('answers note_failed when Cloudbeds refuses, logging no contact details', async () => {
      addReservationNote.mockRejectedValue(
        new CloudbedsAPIError(
          'Cloudbeds postReservationNote failed: note +13605550142 ada@new.example',
          400,
        ),
      );

      await expect(
        add({ phone: '3605550142', email: 'ada@new.example' }),
      ).resolves.toEqual({
        success: false,
        reason: GuestUpdateFailureReason.NOTE_FAILED,
      });
      expect(logged()).not.toMatch(/ada@new\.example|3605550142|Lovelace/);
    });

    it('answers update_uncertain when Cloudbeds does not answer in time', async () => {
      addReservationNote.mockReturnValue(new Promise(() => {}));

      await expect(add({ phone: '3605550142' })).resolves.toEqual({
        success: false,
        reason: GuestUpdateFailureReason.UPDATE_UNCERTAIN,
      });
    });

    it('refuses a hotel that is not on Cloudbeds', async () => {
      await expect(
        add({ phone: '3605550142' }, {
          ...HOTEL,
          pms_provider: PmsProvider.MEWS,
        } as Hotel),
      ).resolves.toEqual({
        success: false,
        reason: GuestUpdateFailureReason.NOT_SUPPORTED,
      });
      expect(getReservationByIdOrThrow).not.toHaveBeenCalled();
    });

    it('logs the fields saved, never the values', async () => {
      await add({ phone: '3605550142', email: 'ada@new.example' });

      expect(logged()).not.toMatch(/ada@new\.example|3605550142|Lovelace/);
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('guest contact noted'),
        expect.objectContaining({ saved: ['phone', 'email'] }),
      );
    });
  });
});
