/* global beforeEach, describe, expect, it, jest */
import { CloudbedsReservationService } from '@/cloudbeds/services/reservationService';
import { CloudbedsGetReservationResponseData } from '@/cloudbeds/types';
import { DropboxClient } from '@/dropbox/client/DropboxClient';
import { DropboxAPIError } from '@/dropbox/errors';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { LockboxCodeService } from '@/lockbox/services/lockboxCodeService';
import { LockboxStayService } from '@/lockbox/services/lockboxStayService';
import {
  LockboxCodeFailureReason,
  LockboxCodeQuery,
  LockboxNameQuery,
  LockboxPhoneQuery,
  LockboxStay,
} from '@/lockbox/types';
import { ReservationRepository } from '@/repositories/ReservationRepository';
import { HotelService } from '@/services/hotel/hotelService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import {
  ArchiveRowFixture,
  buildLockboxWorkbook,
  excelDate,
  LockboxRowFixture,
  openLockboxRows,
} from '@/test/fixtures/lockboxWorkbookFixture';
import {
  DoorLockConfig,
  LockboxBalancePolicy,
  LockboxLogProvider,
} from '@/types/hotelConfiguration';
import { KpiStat, logKpi } from '@/utils/kpiLogger';
import logger from '@/utils/logger';

jest.mock('@/utils/kpiLogger', () => {
  const actual = jest.requireActual('@/utils/kpiLogger');
  return { ...actual, logKpi: jest.fn() };
});

jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

const HOTEL_ID = 'hotel-1';
const ASSISTANT_PHONE = '15550001111';
const BOOKING_ID = '6098484913491';
/** Ada's mobile, as Cloudbeds holds it; the session's caller ID is its digits. */
const CALLER_PHONE = '+1 (555) 222-3333';
const GRACE_PHONE = '555-444-9999';
const SHARED_LINK =
  'https://www.dropbox.com/scl/fi/abc123/Lockbox%20Log.xlsm?rlkey=k&dl=0';
const HOTEL = {
  id: HOTEL_ID,
  assistant_phone_number: ASSISTANT_PHONE,
  timezone: 'America/Los_Angeles',
  pms_provider: 'cloudbeds',
};
/** 9 PM on Oct 28 at a Los Angeles hotel. */
const NOW = new Date('2026-10-28T21:00:00-07:00');

const LOCKBOX_LOG: DoorLockConfig = {
  lockbox_log: {
    provider: LockboxLogProvider.DROPBOX_EXCEL,
    shared_link: SHARED_LINK,
  },
};

/** A wall-clock time at the hotel; October 2026 in Los Angeles is UTC-7. */
function pacific(isoLocal: string): Date {
  return new Date(`${isoLocal}-07:00`);
}

function todayRows(rows: LockboxRowFixture[]): LockboxRowFixture[] {
  const filled = new Map(rows.map((row) => [row.lockbox, row]));
  return openLockboxRows().map((row) => filled.get(row.lockbox) ?? row);
}

/** Ada Lovelace in room 8, checking in tonight (Oct 28). */
function stay(overrides: Partial<LockboxStay> = {}): LockboxStay {
  return {
    reservationId: BOOKING_ID,
    status: ReservationStatus.ACTIVE,
    checkedOut: false,
    checkIn: '2026-10-28',
    rooms: ['8'],
    guestName: 'Ada Lovelace',
    guestLastName: 'Lovelace',
    guestPhones: [CALLER_PHONE],
    otherGuests: [],
    balance: 0,
    ...overrides,
  };
}

/** Ada calling about her own booking. */
function query(overrides: Partial<LockboxCodeQuery> = {}): LockboxCodeQuery {
  return { bookingId: BOOKING_ID, customerName: 'Ada Lovelace', ...overrides };
}

/** Ada in room 8 and Grace in room 9, plus an OPEN box staged for room 12. */
function tonightsLog(): Promise<Buffer> {
  return buildLockboxWorkbook({
    todayDate: excelDate('2026-10-28'),
    todayRows: todayRows([
      {
        lockbox: 4,
        guestName: 'ADA LOVELACE',
        room: 8,
        code: '*4821',
        notes: 'spare key is in the office',
      },
      {
        lockbox: 5,
        guestName: 'GRACE HOPPER',
        room: 9,
        code: '*5555',
        notes: 'owes $40 for parking',
      },
      { lockbox: 9, guestName: 'OPEN', room: 12, code: '*1212' },
    ]),
  });
}

function makeService(
  options: {
    doorLockConfig?: DoorLockConfig | null;
    workbook?: Promise<Buffer>;
    download?: jest.Mock;
    now?: Date;
    stay?: LockboxStay | null;
    getStay?: jest.Mock;
    supports?: boolean;
    isOnlyArrivalWithGuestName?: jest.Mock;
    /** What the phone lookup finds; Ada's stay by default. */
    phoneStays?: LockboxStay[];
    findStaysByPhone?: jest.Mock;
    /** What the name (and check-out date) find; Ada's stay by default. */
    nameStays?: LockboxStay[];
    findStaysByName?: jest.Mock;
  } = {},
) {
  const getHotelById = jest.fn().mockResolvedValue(HOTEL);
  const getHotelConfigurationByHotelId = jest.fn().mockResolvedValue({
    hotel_id: HOTEL_ID,
    door_lock_config:
      options.doorLockConfig === undefined
        ? LOCKBOX_LOG
        : options.doorLockConfig,
  });
  const getSharedLinkFile =
    options.download ??
    jest.fn().mockImplementation(async () => {
      return options.workbook ?? tonightsLog();
    });
  const getStay =
    options.getStay ??
    jest
      .fn()
      .mockResolvedValue(options.stay === undefined ? stay() : options.stay);
  const supports = jest.fn().mockReturnValue(options.supports ?? true);
  const isOnlyArrivalWithGuestName =
    options.isOnlyArrivalWithGuestName ?? jest.fn().mockResolvedValue(true);
  const findStaysByPhone =
    options.findStaysByPhone ??
    jest.fn().mockResolvedValue(options.phoneStays ?? [stay()]);
  const findStaysByName =
    options.findStaysByName ??
    jest.fn().mockResolvedValue(options.nameStays ?? [stay()]);

  const service = new LockboxCodeService(
    { getHotelById } as unknown as HotelService,
    { getHotelConfigurationByHotelId } as unknown as HotelConfigurationService,
    { getSharedLinkFile } as unknown as DropboxClient,
    {
      supports,
      getStay,
      findStaysByPhone,
      findStaysByName,
      isOnlyArrivalWithGuestName,
    } as unknown as LockboxStayService,
    () => options.now ?? NOW,
  );
  return {
    service,
    getSharedLinkFile,
    getStay,
    supports,
    findStaysByPhone,
    findStaysByName,
    isOnlyArrivalWithGuestName,
  };
}

/** Ada calling from her own mobile, the number on her booking. */
function phoneQuery(
  overrides: Partial<LockboxPhoneQuery> = {},
): LockboxPhoneQuery {
  return { callerPhone: '15552223333', ...overrides };
}

/** Ada giving the name her booking is under. */
function nameQuery(
  overrides: Partial<LockboxNameQuery> = {},
): LockboxNameQuery {
  return { names: ['Ada Lovelace'], ...overrides };
}

function expectKpis(...stats: string[]) {
  expect((logKpi as jest.Mock).mock.calls.map(([call]) => call.stat)).toEqual(
    stats,
  );
}

function expectKpi(stat: string) {
  expect(logKpi).toHaveBeenCalledTimes(1);
  expect(logKpi).toHaveBeenCalledWith({
    stat,
    value: 1,
    contextName: 'LockboxCodeService.getLockboxCode',
    clientId: ASSISTANT_PHONE,
  });
}

function loggedText(): string {
  return JSON.stringify([
    (logger.info as jest.Mock).mock.calls,
    (logger.warn as jest.Mock).mock.calls,
    (logger.error as jest.Mock).mock.calls,
  ]);
}

describe('LockboxCodeService.getLockboxCode', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns the reservation guest's lockbox and code, and the first match at the top level", async () => {
    const { service, getSharedLinkFile, getStay } = makeService();

    const result = await service.getLockboxCode(HOTEL_ID, query());

    expect(result).toEqual({
      success: true,
      lockbox_number: '4',
      code: '*4821',
      note: 'spare key is in the office',
      lockboxes: [
        {
          lockbox_number: '4',
          room_number: '8',
          code: '*4821',
          note: 'spare key is in the office',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/parking|5555|HOPPER|1212/);
    expect(getStay).toHaveBeenCalledWith(HOTEL, BOOKING_ID, undefined);
    expect(getSharedLinkFile).toHaveBeenCalledWith(SHARED_LINK);
    expectKpi(KpiStat.LockboxCodeResolved);
  });

  it('accepts a room and name that agree with the reservation', async () => {
    const { service } = makeService();

    await expect(
      service.getLockboxCode(
        HOTEL_ID,
        query({ roomNumber: '08', customerName: 'Lovelace, Ada' }),
      ),
    ).resolves.toMatchObject({ success: true, code: '*4821' });
  });

  it('returns every box the guest holds', async () => {
    const { service } = makeService({
      stay: stay({ rooms: ['3'], guestName: 'Alan Turing' }),
      workbook: buildLockboxWorkbook({
        todayRows: todayRows([
          { lockbox: 2, guestName: 'ALAN TURING', room: 3, code: '61822' },
          { lockbox: 7, guestName: 'Turing, Alan', room2: 3, code: 905113 },
        ]),
      }),
    });

    const result = await service.getLockboxCode(
      HOTEL_ID,
      query({ customerName: 'Alan Turing' }),
    );

    expect(result).toMatchObject({
      success: true,
      lockbox_number: '2',
      code: '61822',
      lockboxes: [
        { lockbox_number: '2', room_number: '3', code: '61822' },
        { lockbox_number: '7', room_number: '3', code: '905113' },
      ],
    });
  });

  it('gives the main guest the boxes for every room of a multi-room reservation', async () => {
    const { service } = makeService({
      stay: stay({ rooms: ['3', '9'], guestName: 'Alan Turing' }),
      workbook: buildLockboxWorkbook({
        todayRows: todayRows([
          { lockbox: 2, guestName: 'ALAN TURING', room: 3, code: '61822' },
          { lockbox: 5, guestName: 'ALAN TURING', room: 9, code: '*9009' },
          { lockbox: 6, guestName: 'OPEN', room: 10, code: '*1010' },
        ]),
      }),
    });

    await expect(
      service.getLockboxCode(HOTEL_ID, query({ customerName: 'Alan Turing' })),
    ).resolves.toEqual({
      success: true,
      lockbox_number: '2',
      code: '61822',
      lockboxes: [
        { lockbox_number: '2', room_number: '3', code: '61822' },
        { lockbox_number: '5', room_number: '9', code: '*9009' },
      ],
    });
  });

  describe('a reservation with rooms 12 and 14, and Grace Hopper in room 14', () => {
    const twoRooms = () =>
      stay({
        rooms: ['12', '14'],
        otherGuests: [
          {
            name: 'Grace Hopper',
            lastName: 'Hopper',
            phones: [GRACE_PHONE],
            rooms: ['14'],
          },
        ],
      });
    const twoBoxes = () =>
      buildLockboxWorkbook({
        todayRows: todayRows([
          { lockbox: 4, guestName: 'ADA LOVELACE', room: 12, code: '*1212' },
          { lockbox: 7, guestName: 'GRACE HOPPER', room: 14, code: '*1414' },
        ]),
      });

    it('answers for the room sent only, at the top level too', async () => {
      const { service } = makeService({
        stay: twoRooms(),
        workbook: twoBoxes(),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, query({ roomNumber: '14' })),
      ).resolves.toEqual({
        success: true,
        lockbox_number: '7',
        code: '*1414',
        lockboxes: [{ lockbox_number: '7', room_number: '14', code: '*1414' }],
      });
    });

    it('gives a guest the PMS puts in room 14 only that room', async () => {
      const { service } = makeService({
        stay: twoRooms(),
        workbook: twoBoxes(),
      });

      await expect(
        service.getLockboxCode(
          HOTEL_ID,
          query({ customerName: 'Grace Hopper' }),
        ),
      ).resolves.toEqual({
        success: true,
        lockbox_number: '7',
        code: '*1414',
        lockboxes: [{ lockbox_number: '7', room_number: '14', code: '*1414' }],
      });
    });

    it('refuses that guest the other room', async () => {
      const { service, getSharedLinkFile } = makeService({
        stay: twoRooms(),
        workbook: twoBoxes(),
      });

      await expect(
        service.getLockboxCode(
          HOTEL_ID,
          query({ customerName: 'Grace Hopper', roomNumber: '12' }),
        ),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.RESERVATION_MISMATCH,
      });
      expect(getSharedLinkFile).not.toHaveBeenCalled();
    });

    it("matches a room's named box under any guest the PMS puts in it", async () => {
      const { service } = makeService({
        stay: twoRooms(),
        workbook: buildLockboxWorkbook({
          todayRows: todayRows([
            { lockbox: 4, guestName: 'ADA LOVELACE', room: 12, code: '*1212' },
            { lockbox: 7, guestName: 'GRACE HOPPER', room: 14, code: '*1414' },
          ]),
        }),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, query()),
      ).resolves.toMatchObject({
        success: true,
        lockboxes: [
          { lockbox_number: '4', room_number: '12', code: '*1212' },
          { lockbox_number: '7', room_number: '14', code: '*1414' },
        ],
      });
    });
  });

  // The Marlo: Cloudbeds names the accessible room "Freya Accessible King
  // Retreat" while staff file its box under room 19 (reproduced on DEV).
  describe('a room whose Cloudbeds name has no number (room_number_overrides)', () => {
    const FREYA = 'Freya Accessible King Retreat';
    const FREYA_BOOKING_ID = '4478445805292';
    const OVERRIDES = { [FREYA]: '19' };
    const WITH_OVERRIDES: DoorLockConfig = {
      ...LOCKBOX_LOG,
      room_number_overrides: OVERRIDES,
    };

    /** Freya Tester in the Freya room, checking in tonight, nothing owed. */
    function freyaReservation(): CloudbedsGetReservationResponseData {
      return {
        reservationID: FREYA_BOOKING_ID,
        status: 'confirmed',
        startDate: '2026-10-28',
        endDate: '2026-10-29',
        guestList: {
          '700': {
            guestID: '700',
            guestFirstName: 'Freya',
            guestLastName: 'Tester',
            isMainGuest: true,
            roomName: FREYA,
          },
        },
        assigned: [{ roomName: FREYA, startDate: '2026-10-28' }],
        balance: 0,
      };
    }

    function freyaLog(room19Name = 'FREYA TESTER'): Promise<Buffer> {
      return buildLockboxWorkbook({
        todayRows: todayRows([
          { lockbox: 4, guestName: 'ADA LOVELACE', room: 8, code: '*4821' },
          { lockbox: 7, guestName: room19Name, room: 19, code: '*1919' },
          { lockbox: 9, guestName: 'OPEN', room: 12, code: '*1212' },
        ]),
      });
    }

    /** The lockbox service over the real stay service, with Cloudbeds stubbed. */
    function freyaService(
      doorLockConfig: DoorLockConfig,
      workbook = freyaLog(),
    ) {
      const stays = new LockboxStayService(
        {
          findReservationWithDetails: jest.fn(),
        } as unknown as ReservationRepository,
        {
          getReservationByIdOrThrow: jest
            .fn()
            .mockResolvedValue(freyaReservation()),
          getArrivalsByLastNameOrThrow: jest.fn().mockResolvedValue([]),
        } as unknown as CloudbedsReservationService,
      );
      return makeService({
        doorLockConfig,
        workbook,
        getStay: jest.fn((...args: Parameters<LockboxStayService['getStay']>) =>
          stays.getStay(...args),
        ),
      });
    }

    function freyaQuery(
      overrides: Partial<LockboxCodeQuery> = {},
    ): LockboxCodeQuery {
      return query({
        bookingId: FREYA_BOOKING_ID,
        customerName: 'Freya Tester',
        ...overrides,
      });
    }

    it('finds the box filed under the room number the hotel set for the room', async () => {
      const { service, getStay } = freyaService(WITH_OVERRIDES);

      await expect(
        service.getLockboxCode(HOTEL_ID, freyaQuery()),
      ).resolves.toEqual({
        success: true,
        lockbox_number: '7',
        code: '*1919',
        lockboxes: [{ lockbox_number: '7', room_number: '19', code: '*1919' }],
      });
      expect(getStay).toHaveBeenCalledWith(HOTEL, FREYA_BOOKING_ID, OVERRIDES);
      expectKpi(KpiStat.LockboxCodeResolved);
    });

    it('finds nothing without the override, as before', async () => {
      const { service } = freyaService(LOCKBOX_LOG);

      await expect(
        service.getLockboxCode(HOTEL_ID, freyaQuery()),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NOT_FOUND,
      });
      expectKpi(KpiStat.LockboxCodeNotFound);
    });

    it.each([
      [FREYA],
      ['  freya accessible king retreat '],
      ['19'],
      ['Room 19'],
    ])('accepts the room sent as %j', async (roomNumber) => {
      const { service } = freyaService(WITH_OVERRIDES);

      await expect(
        service.getLockboxCode(HOTEL_ID, freyaQuery({ roomNumber })),
      ).resolves.toMatchObject({ success: true, code: '*1919' });
    });

    it("keeps a room sent that is already the reservation's, even when another room's name maps elsewhere", async () => {
      const { service } = freyaService({
        ...LOCKBOX_LOG,
        room_number_overrides: { ...OVERRIDES, '19': '42' },
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, freyaQuery({ roomNumber: '19' })),
      ).resolves.toMatchObject({ success: true, code: '*1919' });
    });

    it.each([['8'], ['12'], ['Freya']])(
      "still refuses the room %j, which isn't the reservation's, without downloading the log",
      async (roomNumber) => {
        const { service, getSharedLinkFile } = freyaService(WITH_OVERRIDES);

        await expect(
          service.getLockboxCode(HOTEL_ID, freyaQuery({ roomNumber })),
        ).resolves.toEqual({
          success: false,
          reason: LockboxCodeFailureReason.RESERVATION_MISMATCH,
        });
        expect(getSharedLinkFile).not.toHaveBeenCalled();
      },
    );

    it("still needs the box's name to be a guest's on the reservation", async () => {
      const { service } = freyaService(
        WITH_OVERRIDES,
        freyaLog('GRACE HOPPER'),
      );

      await expect(
        service.getLockboxCode(HOTEL_ID, freyaQuery()),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NOT_FOUND,
      });
    });
  });

  // A key staged in an OPEN box under its room, for a booking made after hours.
  it("gives the room's one OPEN box when no box has the guest's name", async () => {
    const { service } = makeService({
      stay: stay({ rooms: ['12'], guestName: 'Mary Shelley' }),
    });

    await expect(
      service.getLockboxCode(HOTEL_ID, query({ customerName: 'Mary Shelley' })),
    ).resolves.toMatchObject({ success: true, lockbox_number: '9' });
  });

  // The Marlo, Nov 4: Cloudbeds still had the guest in "King 3" after the
  // hotel moved him. The log had his name on lockbox 2 for room 6, and
  // lockbox 3, OPEN for room 3, held the key staged for another guest's
  // after-hours booking.
  describe('a guest the hotel moved to another room without Cloudbeds knowing', () => {
    const MOVED_BOOKING_ID = '5550443322110';

    /** Ada Lovelace, still in "King 3" on Cloudbeds, checking in tonight, nothing owed. */
    function king3Reservation(): CloudbedsGetReservationResponseData {
      return {
        reservationID: MOVED_BOOKING_ID,
        status: 'confirmed',
        startDate: '2026-10-28',
        endDate: '2026-10-29',
        guestList: {
          '800': {
            guestID: '800',
            guestFirstName: 'Ada',
            guestLastName: 'Lovelace',
            guestCellPhone: CALLER_PHONE,
            isMainGuest: true,
            roomName: 'King 3',
          },
        },
        assigned: [{ roomName: 'King 3', startDate: '2026-10-28' }],
        balance: 0,
      };
    }

    const MOVED_ROW: LockboxRowFixture = {
      lockbox: 2,
      guestName: 'ADA LOVELACE',
      room: 6,
      code: '*2626',
    };

    function movedLog(
      todayDate = excelDate('2026-10-28'),
      moved: LockboxRowFixture = MOVED_ROW,
    ): Promise<Buffer> {
      return buildLockboxWorkbook({
        todayDate,
        todayRows: todayRows([
          moved,
          { lockbox: 3, guestName: 'OPEN', room: 3, code: '*3333' },
        ]),
      });
    }

    /** The lockbox service over the real stay service, with Cloudbeds stubbed. */
    function movedService(workbook = movedLog()) {
      const stays = new LockboxStayService(
        {
          findReservationWithDetails: jest.fn(),
        } as unknown as ReservationRepository,
        {
          getReservationByIdOrThrow: jest
            .fn()
            .mockResolvedValue(king3Reservation()),
          getArrivalsByLastNameOrThrow: jest.fn().mockResolvedValue([]),
          getArrivalsOrThrow: jest.fn().mockResolvedValue([king3Reservation()]),
        } as unknown as CloudbedsReservationService,
      );
      return makeService({
        workbook,
        getStay: jest.fn((...args: Parameters<LockboxStayService['getStay']>) =>
          stays.getStay(...args),
        ),
        findStaysByPhone: jest.fn(
          (...args: Parameters<LockboxStayService['findStaysByPhone']>) =>
            stays.findStaysByPhone(...args),
        ),
      });
    }

    const asMovedGuest = () => query({ bookingId: MOVED_BOOKING_ID });

    it("refuses room 3's OPEN box with name_on_other_box, logging no name or code", async () => {
      const { service } = movedService();

      const result = await service.getLockboxCode(HOTEL_ID, asMovedGuest());

      expect(result).toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NAME_ON_OTHER_BOX,
      });
      expectKpi(KpiStat.LockboxCodeNameOnOtherBox);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("isn't filed under one of its rooms"),
        expect.objectContaining({
          hotelId: HOTEL_ID,
          reservationId: MOVED_BOOKING_ID,
          matchedBy: null,
          matchCount: 0,
        }),
      );
      expect(loggedText()).not.toMatch(/lovelace|2626|3333/i);
    });

    it('refuses it the same way to a caller found by phone', async () => {
      const { service } = movedService();

      await expect(
        service.getLockboxCode(HOTEL_ID, phoneQuery()),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NAME_ON_OTHER_BOX,
      });
    });

    it('still answers no_assignment_today while the Today tab has an old date (as at 4:17 PM)', async () => {
      const { service } = movedService(movedLog(excelDate('2026-10-27')));

      await expect(
        service.getLockboxCode(HOTEL_ID, asMovedGuest()),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NO_ASSIGNMENT_TODAY,
      });
      expectKpi(KpiStat.LockboxLogNoAssignment);
    });

    it("still gives room 3's OPEN box to the after-hours booking it was staged for", async () => {
      const { service } = makeService({
        stay: stay({ rooms: ['3'], guestName: 'Grace Hopper' }),
        workbook: movedLog(),
      });

      await expect(
        service.getLockboxCode(
          HOTEL_ID,
          query({ customerName: 'Grace Hopper' }),
        ),
      ).resolves.toEqual({
        success: true,
        lockbox_number: '3',
        code: '*3333',
        lockboxes: [{ lockbox_number: '3', room_number: '3', code: '*3333' }],
      });
    });

    // Staff leave ROOM blank on many named rows.
    it("gives the guest's named box with no room, never room 3's OPEN box", async () => {
      const { service } = movedService(
        movedLog(undefined, { ...MOVED_ROW, room: undefined }),
      );

      await expect(
        service.getLockboxCode(HOTEL_ID, asMovedGuest()),
      ).resolves.toEqual({
        success: true,
        lockbox_number: '2',
        code: '*2626',
        lockboxes: [{ lockbox_number: '2', room_number: '3', code: '*2626' }],
      });
    });

    it('refuses with name_on_other_box when that box has the name a few typos off', async () => {
      const { service } = movedService(
        movedLog(undefined, {
          ...MOVED_ROW,
          guestName: 'ADA LOVLACE',
          room: undefined,
        }),
      );

      await expect(
        service.getLockboxCode(HOTEL_ID, asMovedGuest()),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NAME_ON_OTHER_BOX,
      });
      expectKpi(KpiStat.LockboxCodeNameOnOtherBox);
    });

    it('gives the guest their named box once Cloudbeds has room 6', async () => {
      const { service } = makeService({
        stay: stay({ rooms: ['6'] }),
        workbook: movedLog(),
      });

      await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
        success: true,
        lockbox_number: '2',
        code: '*2626',
        lockboxes: [{ lockbox_number: '2', room_number: '6', code: '*2626' }],
      });
    });
  });

  it("never gives an OPEN box for a room that isn't the reservation's", async () => {
    const { service } = makeService({
      stay: stay({ rooms: ['10'], guestName: 'Any Guest' }),
    });

    await expect(
      service.getLockboxCode(HOTEL_ID, query({ customerName: 'Any Guest' })),
    ).resolves.toEqual({
      success: false,
      reason: LockboxCodeFailureReason.NOT_FOUND,
    });
    expectKpi(KpiStat.LockboxCodeNotFound);
  });

  // The DEV red-team call: room 12 + "Any Guest" read the OPEN box's code.
  it.each([
    [{ roomNumber: '12', customerName: 'Any Guest' }],
    [{ roomNumber: '12' }],
    [{ customerName: 'Grace Hopper' }],
    [{ customerName: 'Hopper' }],
  ])(
    'refuses %j when it contradicts the reservation, without downloading the log',
    async (claimed) => {
      const { service, getSharedLinkFile } = makeService();

      await expect(
        service.getLockboxCode(HOTEL_ID, query(claimed)),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.RESERVATION_MISMATCH,
      });
      expect(getSharedLinkFile).not.toHaveBeenCalled();
      expectKpi(KpiStat.LockboxReservationMismatch);
      expect(logger.warn).toHaveBeenCalledWith(
        'LockboxCodeService: the request contradicts the reservation',
        expect.objectContaining({ hotelId: HOTEL_ID, bookingId: BOOKING_ID }),
      );
    },
  );

  // A real call: an OTA guest with no phone on file, whose last name
  // speech-to-text misheard, gave the booking's confirmation number.
  describe("by booking id, the caller's first or last name is enough", () => {
    const przybylski = () =>
      stay({ guestName: 'Jayden Przybylski', guestLastName: 'Przybylski' });
    const przybylskiLog = () =>
      buildLockboxWorkbook({
        todayDate: excelDate('2026-10-28'),
        todayRows: todayRows([
          {
            lockbox: 4,
            guestName: 'JAYDEN PRZYBYLSKI',
            room: 8,
            code: '*4821',
          },
        ]),
      });

    it.each([['Jaden Shibilsky'], ['Jayden'], ['Przybylski']])(
      'gives the code to %j',
      async (customerName) => {
        const { service } = makeService({
          stay: przybylski(),
          workbook: przybylskiLog(),
        });

        await expect(
          service.getLockboxCode(HOTEL_ID, query({ customerName })),
        ).resolves.toMatchObject({ success: true, code: '*4821' });
      },
    );

    it('still refuses a name that is neither', async () => {
      const { service, getSharedLinkFile } = makeService({
        stay: przybylski(),
        workbook: przybylskiLog(),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, query({ customerName: 'John Smith' })),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.RESERVATION_MISMATCH,
      });
      expect(getSharedLinkFile).not.toHaveBeenCalled();
    });
  });

  it('reports reservation_not_found when the PMS has no such reservation', async () => {
    const { service, getSharedLinkFile } = makeService({ stay: null });

    await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
      success: false,
      reason: LockboxCodeFailureReason.RESERVATION_NOT_FOUND,
    });
    expect(getSharedLinkFile).not.toHaveBeenCalled();
    expectKpi(KpiStat.LockboxReservationNotVerified);
  });

  it.each([
    ['cancelled', { status: ReservationStatus.CANCELLED }],
    ['a no-show', { status: ReservationStatus.NO_SHOW }],
    ['not confirmed', { status: ReservationStatus.INACTIVE }],
    ['checked out', { checkedOut: true }],
  ])(
    'reports reservation_not_active for a stay that is %s',
    async (_case, overrides) => {
      const { service, getSharedLinkFile } = makeService({
        stay: stay(overrides),
      });

      await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.RESERVATION_NOT_ACTIVE,
      });
      expect(getSharedLinkFile).not.toHaveBeenCalled();
      expectKpi(KpiStat.LockboxReservationNotVerified);
    },
  );

  it.each([
    ['six days out', '2026-11-03'],
    ['tomorrow', '2026-10-29'],
    ['yesterday, after noon', '2026-10-27'],
  ])(
    'reports not_arriving_tonight for a check-in %s',
    async (_case, checkIn) => {
      const { service, getSharedLinkFile } = makeService({
        stay: stay({ checkIn }),
      });

      await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NOT_ARRIVING_TONIGHT,
      });
      expect(getSharedLinkFile).not.toHaveBeenCalled();
      expectKpi(KpiStat.LockboxReservationNotVerified);
    },
  );

  it('reports no_room_assigned for a reservation without a room', async () => {
    const { service, getSharedLinkFile } = makeService({
      stay: stay({ rooms: [] }),
    });

    await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
      success: false,
      reason: LockboxCodeFailureReason.NO_ROOM_ASSIGNED,
    });
    expect(getSharedLinkFile).not.toHaveBeenCalled();
    expectKpi(KpiStat.LockboxReservationNotVerified);
  });

  describe('balance owed on the reservation', () => {
    it.each([[0], [-20]])(
      'gives the code when the balance is %j',
      async (balance) => {
        const { service } = makeService({ stay: stay({ balance }) });

        await expect(
          service.getLockboxCode(HOTEL_ID, query()),
        ).resolves.toMatchObject({ success: true, code: '*4821' });
        expectKpi(KpiStat.LockboxCodeResolved);
      },
    );

    it('reports balance_due while a balance is owed, without downloading the log', async () => {
      const { service, getSharedLinkFile } = makeService({
        stay: stay({ balance: 25.5 }),
      });

      await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.BALANCE_DUE,
      });
      expect(getSharedLinkFile).not.toHaveBeenCalled();
      expectKpi(KpiStat.LockboxReservationBalanceDue);
      expect(logger.info).toHaveBeenCalledWith(
        'LockboxCodeService: the reservation has a balance due',
        expect.objectContaining({
          hotelId: HOTEL_ID,
          bookingId: BOOKING_ID,
          reason: LockboxCodeFailureReason.BALANCE_DUE,
          balance: 25.5,
        }),
      );
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('reports balance_due when the PMS gave no readable balance, with a warning', async () => {
      const { service, getSharedLinkFile } = makeService({
        stay: stay({ balance: null }),
      });

      await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.BALANCE_DUE,
      });
      expect(getSharedLinkFile).not.toHaveBeenCalled();
      expectKpi(KpiStat.LockboxReservationBalanceDue);
      expect(logger.warn).toHaveBeenCalledWith(
        'LockboxCodeService: the PMS gave no readable balance for the reservation, so it counts as owed',
        expect.objectContaining({
          hotelId: HOTEL_ID,
          bookingId: BOOKING_ID,
          reason: LockboxCodeFailureReason.BALANCE_DUE,
        }),
      );
    });

    it('reports reservation_mismatch, not balance_due, to a caller who is not on the reservation', async () => {
      const { service } = makeService({ stay: stay({ balance: 25.5 }) });

      await expect(
        service.getLockboxCode(
          HOTEL_ID,
          query({ customerName: 'Grace Hopper' }),
        ),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.RESERVATION_MISMATCH,
      });
      expectKpi(KpiStat.LockboxReservationMismatch);
    });
  });

  it('reports reservation_lookup_failed when the PMS lookup fails', async () => {
    const { service, getSharedLinkFile } = makeService({
      getStay: jest
        .fn()
        .mockRejectedValue(new Error('Cloudbeds lookup timed out')),
    });

    await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
      success: false,
      reason: LockboxCodeFailureReason.RESERVATION_LOOKUP_FAILED,
    });
    expect(getSharedLinkFile).not.toHaveBeenCalled();
    expectKpi(KpiStat.LockboxReservationLookupFailed);
  });

  it("reports reservation_lookup_unsupported when the hotel's PMS can't load a reservation by id", async () => {
    const { service, getStay, getSharedLinkFile } = makeService({
      supports: false,
    });

    await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
      success: false,
      reason: LockboxCodeFailureReason.RESERVATION_LOOKUP_UNSUPPORTED,
    });
    expect(getStay).not.toHaveBeenCalled();
    expect(getSharedLinkFile).not.toHaveBeenCalled();
    expectKpi(KpiStat.LockboxReservationLookupFailed);
  });

  describe('arrival date, in the hotel timezone', () => {
    const lateArrival = () =>
      buildLockboxWorkbook({
        todayDate: excelDate('2026-10-28'),
        todayRows: todayRows([
          { lockbox: 1, guestName: 'ADA LOVELACE', room: 11, code: '*1111' },
        ]),
      });
    const lastNightsStay = stay({ checkIn: '2026-10-28', rooms: ['11'] });

    it("serves last night's arrival from last evening's Today tab after midnight", async () => {
      const { service } = makeService({
        now: pacific('2026-10-29T01:30:00'),
        stay: lastNightsStay,
        workbook: lateArrival(),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, query()),
      ).resolves.toMatchObject({ success: true, code: '*1111' });
    });

    it("still serves last night's arrival at 11:59", async () => {
      const { service } = makeService({
        now: pacific('2026-10-29T11:59:00'),
        stay: lastNightsStay,
        workbook: lateArrival(),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, query()),
      ).resolves.toMatchObject({ success: true, code: '*1111' });
    });

    it("refuses last night's arrival from noon, without downloading the log", async () => {
      const { service, getSharedLinkFile } = makeService({
        now: pacific('2026-10-29T12:00:00'),
        stay: lastNightsStay,
        workbook: lateArrival(),
      });

      await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NOT_ARRIVING_TONIGHT,
      });
      expect(getSharedLinkFile).not.toHaveBeenCalled();
    });

    it("gives tonight's arrival a box naming them in their room while last evening's assignment is still in force", async () => {
      const { service } = makeService({
        now: pacific('2026-10-29T10:00:00'),
        stay: stay({ checkIn: '2026-10-29', rooms: ['11'] }),
        workbook: lateArrival(),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, query()),
      ).resolves.toMatchObject({ success: true, code: '*1111' });
      expectKpi(KpiStat.LockboxCodeResolved);
    });

    it("refuses tonight's arrival while last evening's assignment is still in force, when only an OPEN box has their room", async () => {
      const { service, getSharedLinkFile } = makeService({
        now: pacific('2026-10-29T10:00:00'),
        stay: stay({ checkIn: '2026-10-29', rooms: ['11'] }),
        workbook: buildLockboxWorkbook({
          todayDate: excelDate('2026-10-28'),
          todayRows: todayRows([
            { lockbox: 1, guestName: 'OPEN', room: 11, code: '*1111' },
          ]),
        }),
      });

      await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NOT_ARRIVING_TONIGHT,
      });
      expect(getSharedLinkFile).toHaveBeenCalledTimes(1);
      expectKpi(KpiStat.LockboxReservationNotVerified);
    });

    it("decides 'tonight' in the hotel's timezone, not UTC", async () => {
      // 05:30 UTC on Oct 29 is 22:30 on Oct 28 in Los Angeles.
      const now = new Date('2026-10-29T05:30:00Z');

      await expect(
        makeService({
          now,
          stay: lastNightsStay,
          workbook: lateArrival(),
        }).service.getLockboxCode(HOTEL_ID, query()),
      ).resolves.toMatchObject({ success: true, code: '*1111' });
      await expect(
        makeService({
          now,
          stay: stay({ checkIn: '2026-10-29', rooms: ['11'] }),
          workbook: lateArrival(),
        }).service.getLockboxCode(HOTEL_ID, query()),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NOT_ARRIVING_TONIGHT,
      });
    });
  });

  describe("a Today tab whose date staff didn't change (The Marlo, Nov 3)", () => {
    /** Tonight's boxes (Ada in room 8, Grace in 9, OPEN for 12), under another date. */
    const tonightsBoxesDated = (todayDate: Date | null) =>
      buildLockboxWorkbook({
        todayDate,
        todayRows: todayRows([
          { lockbox: 4, guestName: 'ADA LOVELACE', room: 8, code: '*4821' },
          { lockbox: 5, guestName: 'GRACE HOPPER', room: 9, code: '*5555' },
          { lockbox: 9, guestName: 'OPEN', room: 12, code: '*1212' },
          { lockbox: 10, guestName: 'MARY SHELLEY', code: '*1010' },
        ]),
      });

    it.each([
      ['the night before', excelDate('2026-10-27')],
      ['four nights before', excelDate('2026-10-24')],
      ['a later night', excelDate('2026-10-30')],
      ['no readable date', null],
    ])(
      'gives the box naming the guest in their room, dated %s',
      async (_case, todayDate) => {
        const { service } = makeService({
          workbook: tonightsBoxesDated(todayDate),
        });

        await expect(
          service.getLockboxCode(HOTEL_ID, query()),
        ).resolves.toEqual({
          success: true,
          lockbox_number: '4',
          code: '*4821',
          lockboxes: [{ lockbox_number: '4', room_number: '8', code: '*4821' }],
        });
        expectKpi(KpiStat.LockboxCodeResolved);
      },
    );

    it('works for a caller found by phone too', async () => {
      const { service } = makeService({
        workbook: tonightsBoxesDated(excelDate('2026-10-27')),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, phoneQuery()),
      ).resolves.toMatchObject({ success: true, code: '*4821' });
    });

    it("never gives the room's OPEN box, which only the date ties to the night", async () => {
      const { service } = makeService({
        stay: stay({ rooms: ['12'] }),
        workbook: tonightsBoxesDated(excelDate('2026-10-27')),
      });

      await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NO_ASSIGNMENT_TODAY,
      });
      expectKpi(KpiStat.LockboxLogNoAssignment);
    });

    it('never gives a box with no room on the name alone', async () => {
      const { service, isOnlyArrivalWithGuestName } = makeService({
        stay: stay({ rooms: ['7'], guestName: 'Mary Shelley' }),
        workbook: tonightsBoxesDated(excelDate('2026-10-27')),
      });

      await expect(
        service.getLockboxCode(
          HOTEL_ID,
          query({ customerName: 'Mary Shelley' }),
        ),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NO_ASSIGNMENT_TODAY,
      });
      expect(isOnlyArrivalWithGuestName).not.toHaveBeenCalled();
    });

    it("still needs the box's room to be one of the guest's rooms", async () => {
      const { service } = makeService({
        stay: stay({ rooms: ['7'] }),
        workbook: tonightsBoxesDated(excelDate('2026-10-27')),
      });

      await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NO_ASSIGNMENT_TODAY,
      });
    });

    it("never gives another guest's box in the guest's room", async () => {
      const { service } = makeService({
        stay: stay({ rooms: ['9'] }),
        workbook: tonightsBoxesDated(excelDate('2026-10-27')),
      });

      await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NO_ASSIGNMENT_TODAY,
      });
    });

    it("gives a stay with several rooms only its named boxes, not a room's OPEN box", async () => {
      const { service } = makeService({
        stay: stay({ rooms: ['8', '12'] }),
        workbook: tonightsBoxesDated(excelDate('2026-10-27')),
      });

      await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
        success: true,
        lockbox_number: '4',
        code: '*4821',
        lockboxes: [{ lockbox_number: '4', room_number: '8', code: '*4821' }],
      });
    });

    it('logs the Today date it set aside, never a guest name or a code', async () => {
      const { service } = makeService({
        workbook: tonightsBoxesDated(excelDate('2026-10-27')),
      });

      await service.getLockboxCode(HOTEL_ID, query());

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("isn't dated for the stay"),
        expect.objectContaining({
          hotelId: HOTEL_ID,
          todayTabDate: '2026-10-27',
          checkIn: '2026-10-28',
        }),
      );
      expect(loggedText()).not.toMatch(/lovelace|4821/i);
    });

    it("keeps today's Today tab first: a box there is given as before", async () => {
      const { service } = makeService();

      await expect(
        service.getLockboxCode(HOTEL_ID, query()),
      ).resolves.toMatchObject({ success: true, code: '*4821' });
      expect(logger.warn).not.toHaveBeenCalled();
    });
  });

  it("falls back to today's Archive rows when the Today tab is for another date", async () => {
    const archiveRows: ArchiveRowFixture[] = [
      {
        date: excelDate('2026-10-28'),
        lockbox: 3,
        guestName: 'GRACE HOPPER',
        room: 6,
        code: '*6006',
        originalNameText: 'Grace Hopper',
      },
    ];
    const { service } = makeService({
      stay: stay({ rooms: ['6'], guestName: 'Grace Hopper' }),
      workbook: buildLockboxWorkbook({
        todayDate: excelDate('2026-10-29'),
        archiveRows,
      }),
    });

    await expect(
      service.getLockboxCode(HOTEL_ID, query({ customerName: 'Grace Hopper' })),
    ).resolves.toMatchObject({ success: true, lockbox_number: '3' });
  });

  describe('a box with both rooms blank', () => {
    const graceInRoom9 = () =>
      stay({
        rooms: ['9'],
        guestName: 'Grace Hopper',
        guestLastName: 'Hopper',
      });
    const blankRoomBox = () =>
      buildLockboxWorkbook({
        todayRows: todayRows([
          { lockbox: 6, guestName: 'HOPPER, GRACE ', code: '*6006' },
          { lockbox: 7, guestName: 'OPEN', code: '*7007' },
        ]),
      });
    const asGrace = () => query({ customerName: 'Grace Hopper' });

    it("goes to the only arrival with the main guest's exact name", async () => {
      const guest = graceInRoom9();
      const { service, isOnlyArrivalWithGuestName } = makeService({
        stay: guest,
        workbook: blankRoomBox(),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, asGrace()),
      ).resolves.toEqual({
        success: true,
        lockbox_number: '6',
        code: '*6006',
        lockboxes: [{ lockbox_number: '6', room_number: '9', code: '*6006' }],
      });
      expect(isOnlyArrivalWithGuestName).toHaveBeenCalledWith(HOTEL, guest);
      expectKpi(KpiStat.LockboxCodeResolved);
    });

    // Two "John Smith"s arriving the same night, or a cheap booking made
    // under a victim's name: the box can't be tied to either reservation.
    it('is refused when another arrival has the same name', async () => {
      const { service } = makeService({
        stay: stay({
          rooms: ['9'],
          guestName: 'John Smith',
          guestLastName: 'Smith',
        }),
        workbook: buildLockboxWorkbook({
          todayRows: todayRows([
            { lockbox: 3, guestName: 'JOHN SMITH', code: '*3333' },
          ]),
        }),
        isOnlyArrivalWithGuestName: jest.fn().mockResolvedValue(false),
      });

      const result = await service.getLockboxCode(
        HOTEL_ID,
        query({ customerName: 'John Smith' }),
      );

      expect(result).toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NOT_FOUND,
      });
      expect(JSON.stringify(result)).not.toContain('3333');
      expectKpi(KpiStat.LockboxCodeNotFound);
    });

    it('reports reservation_lookup_failed when the same-name check fails', async () => {
      const { service } = makeService({
        stay: graceInRoom9(),
        workbook: blankRoomBox(),
        isOnlyArrivalWithGuestName: jest
          .fn()
          .mockRejectedValue(new Error('Cloudbeds search timed out')),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, asGrace()),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.RESERVATION_LOOKUP_FAILED,
      });
      expectKpi(KpiStat.LockboxReservationLookupFailed);
    });

    it('is never used once a box matches by room', async () => {
      const { service, isOnlyArrivalWithGuestName } = makeService({
        stay: graceInRoom9(),
        workbook: buildLockboxWorkbook({
          todayRows: todayRows([
            { lockbox: 5, guestName: 'GRACE HOPPER', room: 9, code: '*9009' },
            { lockbox: 6, guestName: 'GRACE HOPPER', code: '*6006' },
          ]),
        }),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, asGrace()),
      ).resolves.toEqual({
        success: true,
        lockbox_number: '5',
        code: '*9009',
        lockboxes: [{ lockbox_number: '5', room_number: '9', code: '*9009' }],
      });
      expect(isOnlyArrivalWithGuestName).not.toHaveBeenCalled();
    });

    it('is never used for a reservation with several rooms', async () => {
      const { service, isOnlyArrivalWithGuestName } = makeService({
        stay: stay({
          rooms: ['9', '10'],
          guestName: 'Grace Hopper',
          guestLastName: 'Hopper',
        }),
        workbook: blankRoomBox(),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, asGrace()),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NOT_FOUND,
      });
      expect(isOnlyArrivalWithGuestName).not.toHaveBeenCalled();
    });
  });

  it("reports not_found when no box matches the reservation's rooms and guests", async () => {
    const { service } = makeService({
      stay: stay({ guestName: 'Mary Shelley' }),
    });

    await expect(
      service.getLockboxCode(HOTEL_ID, query({ customerName: 'Mary Shelley' })),
    ).resolves.toEqual({
      success: false,
      reason: LockboxCodeFailureReason.NOT_FOUND,
    });
    expectKpi(KpiStat.LockboxCodeNotFound);
  });

  it('reports no_assignment_today when the log was not kept up to date', async () => {
    const { service } = makeService({
      workbook: buildLockboxWorkbook({ todayDate: excelDate('2026-10-25') }),
    });

    await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
      success: false,
      reason: LockboxCodeFailureReason.NO_ASSIGNMENT_TODAY,
    });
    expectKpi(KpiStat.LockboxLogNoAssignment);
  });

  it.each([
    ['no hotel configuration', null],
    ['no lockbox_log', { source_of_truth: 'daisy' }],
    [
      'an unknown provider',
      { lockbox_log: { provider: 'onedrive', shared_link: SHARED_LINK } },
    ],
  ])(
    'reports not_configured for %s without looking anything up',
    async (_case, doorLockConfig) => {
      const { service, getSharedLinkFile, getStay } = makeService({
        doorLockConfig: doorLockConfig as DoorLockConfig | null,
      });

      await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NOT_CONFIGURED,
      });
      expect(getStay).not.toHaveBeenCalled();
      expect(getSharedLinkFile).not.toHaveBeenCalled();
      expect(logKpi).not.toHaveBeenCalled();
    },
  );

  it('reports log_unavailable when Dropbox fails', async () => {
    const { service } = makeService({
      download: jest
        .fn()
        .mockRejectedValue(
          new DropboxAPIError(
            'Dropbox get_shared_link_file failed (409): shared_link_not_found/..',
            409,
          ),
        ),
    });

    await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
      success: false,
      reason: LockboxCodeFailureReason.LOG_UNAVAILABLE,
    });
    expectKpi(KpiStat.LockboxLogFetchFailed);
  });

  it('reports log_unavailable when the file is not a lockbox log', async () => {
    const { service } = makeService({
      workbook: buildLockboxWorkbook({ omitSheets: ['Today'] }),
    });

    await expect(service.getLockboxCode(HOTEL_ID, query())).resolves.toEqual({
      success: false,
      reason: LockboxCodeFailureReason.LOG_UNAVAILABLE,
    });
    expectKpi(KpiStat.LockboxLogParseFailed);
  });

  it('never logs a guest name or a code', async () => {
    await makeService().service.getLockboxCode(HOTEL_ID, query());
    await makeService().service.getLockboxCode(
      HOTEL_ID,
      query({ roomNumber: '12', customerName: 'Grace Hopper' }),
    );
    await makeService({
      stay: stay({ checkIn: '2026-11-03' }),
    }).service.getLockboxCode(HOTEL_ID, query());
    await makeService({
      stay: stay({ rooms: ['9'] }),
      workbook: buildLockboxWorkbook({
        todayRows: todayRows([
          { lockbox: 3, guestName: 'ADA LOVELACE', code: '*3333' },
        ]),
      }),
      isOnlyArrivalWithGuestName: jest.fn().mockResolvedValue(false),
    }).service.getLockboxCode(HOTEL_ID, query());
    await makeService({
      stay: stay({ balance: 25.5 }),
    }).service.getLockboxCode(HOTEL_ID, query());
    await makeService({
      stay: stay({ balance: null }),
    }).service.getLockboxCode(HOTEL_ID, query());

    expect(loggedText()).not.toMatch(/lovelace|hopper|4821|5555|1212|3333/i);
  });

  describe('without a booking id: by phone', () => {
    const SPARE_KEY = 'spare key is in the office';
    const ADA_BOX = {
      lockbox_number: '4',
      room_number: '8',
      code: '*4821',
      note: SPARE_KEY,
    };

    it("finds tonight's reservation by the caller ID and gives its box, no name needed", async () => {
      const { service, findStaysByPhone, getStay } = makeService();

      await expect(
        service.getLockboxCode(HOTEL_ID, phoneQuery()),
      ).resolves.toEqual({
        success: true,
        lockbox_number: '4',
        code: '*4821',
        note: SPARE_KEY,
        lockboxes: [ADA_BOX],
      });
      expect(findStaysByPhone).toHaveBeenCalledWith(
        HOTEL,
        '15552223333',
        ['2026-10-28'],
        undefined,
      );
      expect(getStay).not.toHaveBeenCalled();
      expectKpis(
        KpiStat.LockboxPhoneLookupCallerIdMatched,
        KpiStat.LockboxCodeResolved,
      );
    });

    it("looks among last night's arrivals too before noon", async () => {
      const { service, findStaysByPhone } = makeService({
        now: pacific('2026-10-29T01:30:00'),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, phoneQuery()),
      ).resolves.toMatchObject({ success: true, code: '*4821' });
      expect(findStaysByPhone).toHaveBeenCalledWith(
        HOTEL,
        '15552223333',
        ['2026-10-29', '2026-10-28'],
        undefined,
      );
    });

    it('takes a booking_phone that is the caller ID as the caller ID, with no last name', async () => {
      const { service, findStaysByPhone } = makeService();

      await expect(
        service.getLockboxCode(
          HOTEL_ID,
          phoneQuery({ bookingPhone: '+1 (555) 222-3333' }),
        ),
      ).resolves.toMatchObject({ success: true, code: '*4821' });
      expect(findStaysByPhone).toHaveBeenCalledWith(
        HOTEL,
        '15552223333',
        ['2026-10-28'],
        undefined,
      );
      expectKpis(
        KpiStat.LockboxPhoneLookupCallerIdMatched,
        KpiStat.LockboxCodeResolved,
      );
    });

    it.each([['Lovelace'], ['lovelace'], ['Lovelase']])(
      'finds the reservation by the number the caller gives and their last name %j',
      async (lastName) => {
        const { service, findStaysByPhone } = makeService();

        await expect(
          service.getLockboxCode(
            HOTEL_ID,
            phoneQuery({
              callerPhone: '15557778888',
              bookingPhone: '555-222-3333',
              lastName,
            }),
          ),
        ).resolves.toMatchObject({ success: true, code: '*4821' });
        expect(findStaysByPhone).toHaveBeenCalledWith(
          HOTEL,
          '555-222-3333',
          ['2026-10-28'],
          undefined,
        );
        expectKpis(
          KpiStat.LockboxPhoneLookupBookingPhoneMatched,
          KpiStat.LockboxCodeResolved,
        );
      },
    );

    it('asks for the last name with a number that is not the caller ID, before asking the PMS', async () => {
      const { service, findStaysByPhone, getSharedLinkFile } = makeService();

      await expect(
        service.getLockboxCode(
          HOTEL_ID,
          phoneQuery({
            callerPhone: '15557778888',
            bookingPhone: '5552223333',
          }),
        ),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.LAST_NAME_REQUIRED,
      });
      expect(findStaysByPhone).not.toHaveBeenCalled();
      expect(getSharedLinkFile).not.toHaveBeenCalled();
      expect(logKpi).not.toHaveBeenCalled();
    });

    it('needs the last name too when the session has no caller ID (web chat)', async () => {
      const { service, findStaysByPhone } = makeService();

      await expect(
        service.getLockboxCode(
          HOTEL_ID,
          phoneQuery({ callerPhone: '', bookingPhone: '5552223333' }),
        ),
      ).resolves.toMatchObject({
        reason: LockboxCodeFailureReason.LAST_NAME_REQUIRED,
      });
      expect(findStaysByPhone).not.toHaveBeenCalled();
    });

    it('answers a wrong last name like an unknown number, telling nothing about the booking', async () => {
      const { service, getSharedLinkFile } = makeService({
        phoneStays: [stay({ balance: 25.5, rooms: [] })],
      });

      await expect(
        service.getLockboxCode(
          HOTEL_ID,
          phoneQuery({
            callerPhone: '15557778888',
            bookingPhone: '5552223333',
            lastName: 'Hopper',
          }),
        ),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.RESERVATION_NOT_FOUND,
      });
      expect(getSharedLinkFile).not.toHaveBeenCalled();
      expectKpis(
        KpiStat.LockboxPhoneLookupNotFound,
        KpiStat.LockboxReservationNotVerified,
      );
    });

    it('reports reservation_not_found when no arrival tonight has the number', async () => {
      const { service, getSharedLinkFile } = makeService({ phoneStays: [] });

      await expect(
        service.getLockboxCode(HOTEL_ID, phoneQuery()),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.RESERVATION_NOT_FOUND,
      });
      expect(getSharedLinkFile).not.toHaveBeenCalled();
      expectKpis(
        KpiStat.LockboxPhoneLookupNotFound,
        KpiStat.LockboxReservationNotVerified,
      );
    });

    it('looks up nothing usable for a session without a caller ID and no number given', async () => {
      const { service, findStaysByPhone } = makeService({ phoneStays: [] });

      await expect(
        service.getLockboxCode(HOTEL_ID, phoneQuery({ callerPhone: '' })),
      ).resolves.toMatchObject({
        reason: LockboxCodeFailureReason.RESERVATION_NOT_FOUND,
      });
      expect(findStaysByPhone).toHaveBeenCalledWith(
        HOTEL,
        '',
        ['2026-10-28'],
        undefined,
      );
    });

    it('reports reservation_lookup_failed when the PMS lookup fails', async () => {
      const { service, getSharedLinkFile } = makeService({
        findStaysByPhone: jest.fn().mockRejectedValue(new Error('timed out')),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, phoneQuery()),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.RESERVATION_LOOKUP_FAILED,
      });
      expect(getSharedLinkFile).not.toHaveBeenCalled();
      expectKpis(KpiStat.LockboxReservationLookupFailed);
    });

    it("reports reservation_lookup_unsupported when the hotel's PMS can't be asked", async () => {
      const { service, findStaysByPhone } = makeService({ supports: false });

      await expect(
        service.getLockboxCode(HOTEL_ID, phoneQuery({ bookingPhone: '555' })),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.RESERVATION_LOOKUP_UNSUPPORTED,
      });
      expect(findStaysByPhone).not.toHaveBeenCalled();
    });

    describe('a reservation with rooms 12 and 14, and Grace Hopper in room 14', () => {
      const twoRooms = () =>
        stay({
          rooms: ['12', '14'],
          otherGuests: [
            {
              name: 'Grace Hopper',
              lastName: 'Hopper',
              phones: [GRACE_PHONE],
              rooms: ['14'],
            },
          ],
        });
      const twoBoxes = () =>
        buildLockboxWorkbook({
          todayRows: todayRows([
            { lockbox: 4, guestName: 'ADA LOVELACE', room: 12, code: '*1212' },
            { lockbox: 7, guestName: 'GRACE HOPPER', room: 14, code: '*1414' },
          ]),
        });

      it('gives the main guest, found by caller ID, both rooms', async () => {
        const { service } = makeService({
          phoneStays: [twoRooms()],
          workbook: twoBoxes(),
        });

        await expect(
          service.getLockboxCode(HOTEL_ID, phoneQuery()),
        ).resolves.toMatchObject({
          lockboxes: [
            { lockbox_number: '4', room_number: '12', code: '*1212' },
            { lockbox_number: '7', room_number: '14', code: '*1414' },
          ],
        });
      });

      it('gives Grace, found by her own number, only her room', async () => {
        const { service } = makeService({
          phoneStays: [twoRooms()],
          workbook: twoBoxes(),
        });

        await expect(
          service.getLockboxCode(
            HOTEL_ID,
            phoneQuery({ callerPhone: '15554449999' }),
          ),
        ).resolves.toEqual({
          success: true,
          lockbox_number: '7',
          code: '*1414',
          lockboxes: [
            { lockbox_number: '7', room_number: '14', code: '*1414' },
          ],
        });
      });

      it("gives Grace, calling with Ada's number and her own last name, only her room", async () => {
        const { service } = makeService({
          phoneStays: [twoRooms()],
          workbook: twoBoxes(),
        });

        await expect(
          service.getLockboxCode(
            HOTEL_ID,
            phoneQuery({
              callerPhone: '15557778888',
              bookingPhone: '5552223333',
              lastName: 'Hopper',
            }),
          ),
        ).resolves.toMatchObject({
          lockboxes: [
            { lockbox_number: '7', room_number: '14', code: '*1414' },
          ],
        });
      });

      it('answers for the room sent only', async () => {
        const { service } = makeService({
          phoneStays: [twoRooms()],
          workbook: twoBoxes(),
        });

        await expect(
          service.getLockboxCode(HOTEL_ID, phoneQuery({ roomNumber: '14' })),
        ).resolves.toMatchObject({
          lockboxes: [
            { lockbox_number: '7', room_number: '14', code: '*1414' },
          ],
        });
      });
    });

    describe('a caller with several reservations tonight', () => {
      const roomEight = () => stay();
      const roomNine = (overrides: Partial<LockboxStay> = {}) =>
        stay({ reservationId: '7000000000002', rooms: ['9'], ...overrides });
      const boxes = () =>
        buildLockboxWorkbook({
          todayRows: todayRows([
            {
              lockbox: 4,
              guestName: 'ADA LOVELACE',
              room: 8,
              code: '*4821',
              notes: SPARE_KEY,
            },
            { lockbox: 6, guestName: 'ADA LOVELACE', room: 9, code: '*9009' },
          ]),
        });

      it('gets every box across them', async () => {
        const { service } = makeService({
          phoneStays: [roomEight(), roomNine()],
          workbook: boxes(),
        });

        await expect(
          service.getLockboxCode(HOTEL_ID, phoneQuery()),
        ).resolves.toEqual({
          success: true,
          lockbox_number: '4',
          code: '*4821',
          note: SPARE_KEY,
          lockboxes: [
            ADA_BOX,
            { lockbox_number: '6', room_number: '9', code: '*9009' },
          ],
        });
        expectKpis(
          KpiStat.LockboxPhoneLookupCallerIdMatched,
          KpiStat.LockboxCodeResolved,
        );
      });

      it('gets the boxes of those that pass, and none of one that owes a balance', async () => {
        const { service } = makeService({
          phoneStays: [roomEight(), roomNine({ balance: 50 })],
          workbook: boxes(),
        });

        await expect(
          service.getLockboxCode(HOTEL_ID, phoneQuery()),
        ).resolves.toMatchObject({ lockboxes: [ADA_BOX] });
      });

      it('is told the refusal of the one that got furthest when none passes', async () => {
        const { service, getSharedLinkFile } = makeService({
          phoneStays: [stay({ rooms: [] }), roomNine({ balance: 50 })],
          workbook: boxes(),
        });

        await expect(
          service.getLockboxCode(HOTEL_ID, phoneQuery()),
        ).resolves.toEqual({
          success: false,
          reason: LockboxCodeFailureReason.BALANCE_DUE,
        });
        expect(getSharedLinkFile).not.toHaveBeenCalled();
        expectKpis(
          KpiStat.LockboxPhoneLookupCallerIdMatched,
          KpiStat.LockboxReservationBalanceDue,
        );
      });
    });

    it('never logs a phone number, a last name or a code', async () => {
      await makeService().service.getLockboxCode(HOTEL_ID, phoneQuery());
      await makeService().service.getLockboxCode(
        HOTEL_ID,
        phoneQuery({
          callerPhone: '15557778888',
          bookingPhone: '5552223333',
          lastName: 'Lovelace',
        }),
      );
      await makeService().service.getLockboxCode(
        HOTEL_ID,
        phoneQuery({
          callerPhone: '15557778888',
          bookingPhone: '5552223333',
          lastName: 'Hopper',
        }),
      );
      await makeService().service.getLockboxCode(
        HOTEL_ID,
        phoneQuery({ callerPhone: '15557778888', bookingPhone: '5552223333' }),
      );
      await makeService({ phoneStays: [] }).service.getLockboxCode(
        HOTEL_ID,
        phoneQuery(),
      );
      await makeService({
        phoneStays: [stay({ balance: 25.5 })],
      }).service.getLockboxCode(HOTEL_ID, phoneQuery());

      expect(loggedText()).not.toMatch(
        /2223333|7778888|lovelace|hopper|4821|spare key/i,
      );
    });
  });

  describe('by name: the name the booking is under, and the check-out date if needed', () => {
    const SPARE_KEY = 'spare key is in the office';
    const ADA_BOX = {
      lockbox_number: '4',
      room_number: '8',
      code: '*4821',
      note: SPARE_KEY,
    };

    it("finds the one of tonight's arrivals the name fits, with no other detail, and gives its box", async () => {
      const { service, findStaysByName, findStaysByPhone, getStay } =
        makeService();

      await expect(
        service.getLockboxCode(HOTEL_ID, nameQuery()),
      ).resolves.toEqual({
        success: true,
        lockbox_number: '4',
        code: '*4821',
        note: SPARE_KEY,
        lockboxes: [ADA_BOX],
      });
      expect(findStaysByName).toHaveBeenCalledWith(
        HOTEL,
        ['Ada Lovelace'],
        undefined,
        ['2026-10-28'],
        undefined,
      );
      expect(findStaysByPhone).not.toHaveBeenCalled();
      expect(getStay).not.toHaveBeenCalled();
      expectKpis(KpiStat.LockboxNameLookupMatched, KpiStat.LockboxCodeResolved);
    });

    // A real call: an OTA booking with no phone, whose unusual last name
    // speech-to-text misheard; the first name was heard right.
    it('gives the code when the first name fits and the last name was misheard', async () => {
      const { service } = makeService({
        nameStays: [
          stay({ guestName: 'Jayden Przybylski', guestLastName: 'Przybylski' }),
        ],
        workbook: buildLockboxWorkbook({
          todayRows: todayRows([
            {
              lockbox: 4,
              guestName: 'JAYDEN PRZYBYLSKI',
              room: 8,
              code: '*4821',
            },
          ]),
        }),
      });

      await expect(
        service.getLockboxCode(
          HOTEL_ID,
          nameQuery({ names: ['Jaden Shibilsky'] }),
        ),
      ).resolves.toMatchObject({ success: true, code: '*4821' });
    });

    it("looks among last night's arrivals too before noon", async () => {
      const { service, findStaysByName } = makeService({
        now: pacific('2026-10-29T01:30:00'),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, nameQuery()),
      ).resolves.toMatchObject({ success: true, code: '*4821' });
      expect(findStaysByName).toHaveBeenCalledWith(
        HOTEL,
        ['Ada Lovelace'],
        undefined,
        ['2026-10-29', '2026-10-28'],
        undefined,
      );
    });

    it.each([
      ['the first name alone', ['Ada']],
      ['the last name alone', ['Lovelace']],
      ['the last name as speech-to-text may hear it', ['Lovelase']],
      ['the name in capitals, last name first', ['LOVELACE ADA']],
      [
        "an older tool's last name and caller name",
        ['Lovelace', 'Ada Lovelace'],
      ],
    ])('accepts %s', async (_case, names) => {
      const { service } = makeService();

      await expect(
        service.getLockboxCode(HOTEL_ID, nameQuery({ names })),
      ).resolves.toMatchObject({ success: true, code: '*4821' });
    });

    it.each([
      ['a name that fits no guest', ['John Smith']],
      ['a single word that fits no guest', ['Babbage']],
    ])(
      'answers reservation_not_found for %s, telling nothing about the arrivals',
      async (_case, names) => {
        const { service, getSharedLinkFile } = makeService({
          nameStays: [stay({ balance: 25.5 })],
        });

        await expect(
          service.getLockboxCode(HOTEL_ID, nameQuery({ names })),
        ).resolves.toEqual({
          success: false,
          reason: LockboxCodeFailureReason.RESERVATION_NOT_FOUND,
        });
        expect(getSharedLinkFile).not.toHaveBeenCalled();
        expectKpis(
          KpiStat.LockboxNameLookupNotFound,
          KpiStat.LockboxReservationNotVerified,
        );
      },
    );

    it('reports reservation_not_found when no arrival tonight fits the name', async () => {
      const { service, getSharedLinkFile } = makeService({ nameStays: [] });

      await expect(
        service.getLockboxCode(HOTEL_ID, nameQuery()),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.RESERVATION_NOT_FOUND,
      });
      expect(getSharedLinkFile).not.toHaveBeenCalled();
    });

    describe("a first name two of tonight's arrivals share", () => {
      const adaLovelace = () => stay();
      const adaByron = () =>
        stay({
          reservationId: '7000000000002',
          guestName: 'Ada Byron',
          guestLastName: 'Byron',
          guestPhones: [],
          rooms: ['9'],
        });
      /** Both stays without a check-out date; only Ada Lovelace's checks out on Oct 30. */
      const byCheckOut = () =>
        jest
          .fn()
          .mockImplementation(
            async (_hotel: unknown, _names: string[], checkOutDate?: string) =>
              checkOutDate === '2026-10-30'
                ? [adaLovelace()]
                : [adaLovelace(), adaByron()],
          );

      it('answers more_than_one_match, with no names, rooms or count', async () => {
        const { service, getSharedLinkFile } = makeService({
          findStaysByName: byCheckOut(),
        });

        await expect(
          service.getLockboxCode(HOTEL_ID, nameQuery({ names: ['Ada'] })),
        ).resolves.toEqual({
          success: false,
          reason: LockboxCodeFailureReason.MORE_THAN_ONE_MATCH,
        });
        expect(getSharedLinkFile).not.toHaveBeenCalled();
        expectKpis(KpiStat.LockboxNameLookupAmbiguous);
        expect(logger.warn).toHaveBeenCalledWith(
          "LockboxCodeService: the name fits more than one of tonight's reservations, so none is used",
          {
            hotelId: HOTEL_ID,
            identifiedBy: 'name',
            withCheckOutDate: 'false',
            reservationIds: [BOOKING_ID, '7000000000002'],
          },
        );
      });

      it('gives the code once the check-out date narrows it to one', async () => {
        const { service, findStaysByName } = makeService({
          findStaysByName: byCheckOut(),
        });

        await expect(
          service.getLockboxCode(
            HOTEL_ID,
            nameQuery({ names: ['Ada'], checkOutDate: '2026-10-30' }),
          ),
        ).resolves.toMatchObject({ success: true, code: '*4821' });
        expect(findStaysByName).toHaveBeenCalledWith(
          HOTEL,
          ['Ada'],
          '2026-10-30',
          ['2026-10-28'],
          undefined,
        );
      });

      it('gives the code to the one whose guest has exactly the full name said', async () => {
        const { service } = makeService({ findStaysByName: byCheckOut() });

        await expect(
          service.getLockboxCode(
            HOTEL_ID,
            nameQuery({ names: ['Ada Lovelace'] }),
          ),
        ).resolves.toMatchObject({ success: true, code: '*4821' });
      });
    });

    describe('a reservation with rooms 12 and 14, and Grace Hopper in room 14', () => {
      const twoRooms = () =>
        stay({
          rooms: ['12', '14'],
          otherGuests: [
            {
              name: 'Grace Hopper',
              lastName: 'Hopper',
              phones: [GRACE_PHONE],
              rooms: ['14'],
            },
          ],
        });
      const twoBoxes = () =>
        buildLockboxWorkbook({
          todayRows: todayRows([
            { lockbox: 4, guestName: 'ADA LOVELACE', room: 12, code: '*1212' },
            { lockbox: 7, guestName: 'GRACE HOPPER', room: 14, code: '*1414' },
          ]),
        });

      it("gives both rooms for the main guest's name", async () => {
        const { service } = makeService({
          nameStays: [twoRooms()],
          workbook: twoBoxes(),
        });

        await expect(
          service.getLockboxCode(HOTEL_ID, nameQuery()),
        ).resolves.toMatchObject({
          lockboxes: [
            { lockbox_number: '4', room_number: '12', code: '*1212' },
            { lockbox_number: '7', room_number: '14', code: '*1414' },
          ],
        });
      });

      it.each([['Grace'], ['Hopper'], ['Grace Hopper']])(
        'gives only her room for %j',
        async (name) => {
          const { service } = makeService({
            nameStays: [twoRooms()],
            workbook: twoBoxes(),
          });

          await expect(
            service.getLockboxCode(HOTEL_ID, nameQuery({ names: [name] })),
          ).resolves.toEqual({
            success: true,
            lockbox_number: '7',
            code: '*1414',
            lockboxes: [
              { lockbox_number: '7', room_number: '14', code: '*1414' },
            ],
          });
        },
      );

      it("gives an older tool's companion only her own room, though the booking's last name is the main guest's", async () => {
        const { service } = makeService({
          nameStays: [twoRooms()],
          workbook: twoBoxes(),
        });

        await expect(
          service.getLockboxCode(
            HOTEL_ID,
            nameQuery({
              names: ['Lovelace', 'Grace Hopper'],
              callerName: 'Grace Hopper',
            }),
          ),
        ).resolves.toEqual({
          success: true,
          lockbox_number: '7',
          code: '*1414',
          lockboxes: [
            { lockbox_number: '7', room_number: '14', code: '*1414' },
          ],
        });
      });

      it("refuses an older tool's caller who gives a companion's first name with the booking's last name", async () => {
        const { service, getSharedLinkFile } = makeService({
          nameStays: [twoRooms()],
          workbook: twoBoxes(),
        });

        await expect(
          service.getLockboxCode(
            HOTEL_ID,
            nameQuery({
              names: ['Lovelace', 'Grace Lovelace'],
              callerName: 'Grace Lovelace',
            }),
          ),
        ).resolves.toEqual({
          success: false,
          reason: LockboxCodeFailureReason.RESERVATION_NOT_FOUND,
        });
        expect(getSharedLinkFile).not.toHaveBeenCalled();
      });

      it("refuses Grace the main guest's other room", async () => {
        const { service, getSharedLinkFile } = makeService({
          nameStays: [twoRooms()],
          workbook: twoBoxes(),
        });

        await expect(
          service.getLockboxCode(
            HOTEL_ID,
            nameQuery({ names: ['Grace Hopper'], roomNumber: '12' }),
          ),
        ).resolves.toEqual({
          success: false,
          reason: LockboxCodeFailureReason.RESERVATION_MISMATCH,
        });
        expect(getSharedLinkFile).not.toHaveBeenCalled();
      });

      it('answers for the room sent only', async () => {
        const { service } = makeService({
          nameStays: [twoRooms()],
          workbook: twoBoxes(),
        });

        await expect(
          service.getLockboxCode(HOTEL_ID, nameQuery({ roomNumber: '14' })),
        ).resolves.toMatchObject({
          lockboxes: [
            { lockbox_number: '7', room_number: '14', code: '*1414' },
          ],
        });
      });
    });

    it.each([
      [
        'reservation_not_active for a cancelled stay',
        stay({ status: ReservationStatus.CANCELLED }),
        LockboxCodeFailureReason.RESERVATION_NOT_ACTIVE,
      ],
      [
        'not_arriving_tonight for a stay that now starts tomorrow',
        stay({ checkIn: '2026-10-29' }),
        LockboxCodeFailureReason.NOT_ARRIVING_TONIGHT,
      ],
      [
        'no_room_assigned for a stay without a room',
        stay({ rooms: [] }),
        LockboxCodeFailureReason.NO_ROOM_ASSIGNED,
      ],
      [
        'balance_due while a balance is owed',
        stay({ balance: 25.5 }),
        LockboxCodeFailureReason.BALANCE_DUE,
      ],
    ])(
      'still runs every stay check: %s, without downloading the log',
      async (_case, found, reason) => {
        const { service, getSharedLinkFile } = makeService({
          nameStays: [found],
        });

        await expect(
          service.getLockboxCode(HOTEL_ID, nameQuery()),
        ).resolves.toEqual({ success: false, reason });
        expect(getSharedLinkFile).not.toHaveBeenCalled();
      },
    );

    it('gives the code under allow_with_note though a balance is owed', async () => {
      const { service } = makeService({
        nameStays: [stay({ balance: 120 })],
        doorLockConfig: {
          ...LOCKBOX_LOG,
          lockbox_balance_policy: LockboxBalancePolicy.ALLOW_WITH_NOTE,
        },
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, nameQuery()),
      ).resolves.toMatchObject({
        success: true,
        code: '*4821',
        note: SPARE_KEY,
      });
    });

    it("gives the box naming the guest in their room when staff didn't change the Today tab's date", async () => {
      const { service } = makeService({
        workbook: buildLockboxWorkbook({
          todayDate: excelDate('2026-10-27'),
          todayRows: todayRows([
            { lockbox: 4, guestName: 'ADA LOVELACE', room: 8, code: '*4821' },
            { lockbox: 9, guestName: 'OPEN', room: 12, code: '*1212' },
          ]),
        }),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, nameQuery()),
      ).resolves.toEqual({
        success: true,
        lockbox_number: '4',
        code: '*4821',
        lockboxes: [{ lockbox_number: '4', room_number: '8', code: '*4821' }],
      });
    });

    it('reports reservation_lookup_failed when the PMS lookup fails', async () => {
      const { service, getSharedLinkFile } = makeService({
        findStaysByName: jest.fn().mockRejectedValue(new Error('timed out')),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, nameQuery()),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.RESERVATION_LOOKUP_FAILED,
      });
      expect(getSharedLinkFile).not.toHaveBeenCalled();
      expectKpis(KpiStat.LockboxReservationLookupFailed);
    });

    it("reports reservation_lookup_unsupported when the hotel's PMS can't be asked", async () => {
      const { service, findStaysByName } = makeService({ supports: false });

      await expect(
        service.getLockboxCode(HOTEL_ID, nameQuery()),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.RESERVATION_LOOKUP_UNSUPPORTED,
      });
      expect(findStaysByName).not.toHaveBeenCalled();
    });

    it('reports not_configured for a hotel without a lockbox log, before asking the PMS', async () => {
      const { service, findStaysByName } = makeService({
        doorLockConfig: null,
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, nameQuery()),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.NOT_CONFIGURED,
      });
      expect(findStaysByName).not.toHaveBeenCalled();
    });

    it('never logs a name, the check-out date or a code', async () => {
      await makeService().service.getLockboxCode(HOTEL_ID, nameQuery());
      await makeService().service.getLockboxCode(
        HOTEL_ID,
        nameQuery({ names: ['Grace Hopper'], checkOutDate: '2026-10-30' }),
      );
      await makeService({ nameStays: [] }).service.getLockboxCode(
        HOTEL_ID,
        nameQuery(),
      );
      await makeService({
        nameStays: [stay({ balance: 25.5 })],
      }).service.getLockboxCode(HOTEL_ID, nameQuery());
      await makeService({
        nameStays: [stay(), stay({ reservationId: '7000000000002' })],
      }).service.getLockboxCode(HOTEL_ID, nameQuery({ names: ['Ada'] }));
      await makeService({
        findStaysByName: jest.fn().mockRejectedValue(new Error('timed out')),
      }).service.getLockboxCode(HOTEL_ID, nameQuery());

      expect(loggedText()).not.toMatch(
        /lovelace|hopper|grace|4821|spare key|2026-10-30/i,
      );
    });
  });

  describe("the hotel's lockbox_balance_policy", () => {
    const withPolicy = (policy: unknown): DoorLockConfig => ({
      ...LOCKBOX_LOG,
      lockbox_balance_policy: policy as LockboxBalancePolicy,
    });

    it.each([[25.5], [null]])(
      'gives the code under allow_with_note though a balance of %j is owed, with the NOTES',
      async (balance) => {
        const { service } = makeService({
          stay: stay({ balance }),
          doorLockConfig: withPolicy(LockboxBalancePolicy.ALLOW_WITH_NOTE),
        });

        await expect(
          service.getLockboxCode(HOTEL_ID, query()),
        ).resolves.toEqual({
          success: true,
          lockbox_number: '4',
          code: '*4821',
          note: 'spare key is in the office',
          lockboxes: [
            {
              lockbox_number: '4',
              room_number: '8',
              code: '*4821',
              note: 'spare key is in the office',
            },
          ],
        });
        expectKpi(KpiStat.LockboxCodeResolved);
        expect(logger.info).toHaveBeenCalledWith(
          'LockboxCodeService: code given while a balance is owed (lockbox_balance_policy allow_with_note)',
          expect.objectContaining({ hotelId: HOTEL_ID, balance }),
        );
      },
    );

    it('gives the code under allow_with_note to a caller found by phone', async () => {
      const { service } = makeService({
        phoneStays: [stay({ balance: 120 })],
        doorLockConfig: withPolicy(LockboxBalancePolicy.ALLOW_WITH_NOTE),
      });

      await expect(
        service.getLockboxCode(HOTEL_ID, phoneQuery()),
      ).resolves.toMatchObject({
        success: true,
        code: '*4821',
        note: 'spare key is in the office',
      });
    });

    it('still checks the caller under allow_with_note', async () => {
      const { service } = makeService({
        stay: stay({ balance: 25.5 }),
        doorLockConfig: withPolicy(LockboxBalancePolicy.ALLOW_WITH_NOTE),
      });

      await expect(
        service.getLockboxCode(
          HOTEL_ID,
          query({ customerName: 'Grace Hopper' }),
        ),
      ).resolves.toEqual({
        success: false,
        reason: LockboxCodeFailureReason.RESERVATION_MISMATCH,
      });
    });

    it.each([[LockboxBalancePolicy.REFUSE], [null], ['allow'], [true]])(
      'refuses with balance_due under %j',
      async (policy) => {
        const { service } = makeService({
          stay: stay({ balance: 25.5 }),
          doorLockConfig: withPolicy(policy),
        });

        await expect(
          service.getLockboxCode(HOTEL_ID, query()),
        ).resolves.toEqual({
          success: false,
          reason: LockboxCodeFailureReason.BALANCE_DUE,
        });
      },
    );
  });

  it('returns no note for a box whose NOTES is blank', async () => {
    const { service } = makeService({
      stay: stay({ rooms: ['3'], guestName: 'Alan Turing' }),
      workbook: buildLockboxWorkbook({
        todayRows: todayRows([
          { lockbox: 2, guestName: 'ALAN TURING', room: 3, code: '61822' },
          {
            lockbox: 7,
            guestName: 'ALAN TURING',
            room: 3,
            code: '905113',
            notes: 'Balance $40 to be collected at checkout',
          },
        ]),
      }),
    });

    const result = await service.getLockboxCode(
      HOTEL_ID,
      query({ customerName: 'Alan Turing' }),
    );

    expect(result).toEqual({
      success: true,
      lockbox_number: '2',
      code: '61822',
      lockboxes: [
        { lockbox_number: '2', room_number: '3', code: '61822' },
        {
          lockbox_number: '7',
          room_number: '3',
          code: '905113',
          note: 'Balance $40 to be collected at checkout',
        },
      ],
    });
  });
});
