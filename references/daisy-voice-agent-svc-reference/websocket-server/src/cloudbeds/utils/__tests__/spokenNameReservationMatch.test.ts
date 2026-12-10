import { CloudbedsGetReservationResponseData } from '@/cloudbeds/types';
import { findReservationsBySpokenName } from '@/cloudbeds/utils/spokenNameReservationMatch';

const PROPERTY_ID = '316912';
const CHECK_OUT = '2026-11-12';

function stay(
  reservationID: string,
  guests: Array<{
    first: string;
    last: string;
    main?: boolean;
    cell?: string;
  }>,
  overrides: Partial<CloudbedsGetReservationResponseData> = {},
): CloudbedsGetReservationResponseData {
  return {
    reservationID,
    propertyID: PROPERTY_ID,
    status: 'confirmed',
    startDate: '2026-11-10',
    endDate: CHECK_OUT,
    guestList: Object.fromEntries(
      guests.map((guest, index) => [
        `${reservationID}-${index}`,
        {
          guestID: `${reservationID}-${index}`,
          guestFirstName: guest.first,
          guestLastName: guest.last,
          guestCellPhone: guest.cell,
          isMainGuest: guest.main ?? index === 0,
        },
      ]),
    ),
    ...overrides,
  };
}

const byDate = (spokenName: string, callerPhone?: string) => ({
  spokenName,
  propertyID: PROPERTY_ID,
  checkOutDate: CHECK_OUT,
  callerPhone,
});

describe('findReservationsBySpokenName', () => {
  it.each([
    ['Balia', 'Priya', 'Ambalia'],
    ['Steven Smith', 'Stephen', 'Smith'],
    ['McDonald', 'Ann', 'MacDonald'],
    ['Win', 'Lan', 'Nguyen'],
    ['Smith', 'Jo', 'Smyth'],
  ])(
    'finds the one stay for "%s" among the day\'s departures',
    (spoken, first, last) => {
      const rows = [
        stay('1001', [{ first: 'Alan', last: 'Turing' }]),
        stay('1002', [{ first, last }]),
        stay('1003', [{ first: 'Grace', last: 'Hopper' }]),
      ];

      const outcome = findReservationsBySpokenName(rows, byDate(spoken));

      expect(outcome).toMatchObject({ status: 'found', byCallerId: false });
      if (outcome.status !== 'found') throw new Error('not found');
      expect(outcome.matches.map((m) => m.stay.reservationID)).toEqual([
        '1002',
      ]);
    },
  );

  it('does not match a different name ("Brown" for "Green")', () => {
    const rows = [stay('1001', [{ first: 'Ann', last: 'Green' }])];

    expect(findReservationsBySpokenName(rows, byDate('Brown'))).toEqual({
      status: 'none',
    });
  });

  it('matches any guest on the stay, not only the main guest', () => {
    const rows = [
      stay('1001', [
        { first: 'Alan', last: 'Turing', main: true },
        { first: 'Priya', last: 'Ambalia', main: false },
      ]),
    ];

    const outcome = findReservationsBySpokenName(rows, byDate('Balia'));

    expect(outcome).toMatchObject({
      status: 'found',
      matches: [{ guest: { firstName: 'Priya' }, exactName: false }],
    });
  });

  it('marks a name said exactly', () => {
    const rows = [stay('1001', [{ first: 'Priya', last: 'Ambalia' }])];

    expect(findReservationsBySpokenName(rows, byDate('Ambalia'))).toMatchObject(
      { status: 'found', matches: [{ exactName: true }] },
    );
  });

  it('answers several when two guests with similar names leave that day', () => {
    const rows = [
      stay('1001', [{ first: 'John', last: 'Smith' }]),
      stay('1002', [{ first: 'Mary', last: 'Smyth' }]),
    ];

    const outcome = findReservationsBySpokenName(rows, byDate('Smith'));

    expect(outcome.status).toBe('several');
    if (outcome.status !== 'several') throw new Error('not several');
    expect(outcome.matches.map((m) => m.guest.firstName)).toEqual([
      'John',
      'Mary',
    ]);
  });

  it('picks one of several by the caller ID on the stay', () => {
    const rows = [
      stay('1001', [{ first: 'John', last: 'Smith', cell: '(828) 555-0101' }]),
      stay('1002', [{ first: 'Mary', last: 'Smyth', cell: '828-555-0199' }]),
    ];

    const outcome = findReservationsBySpokenName(
      rows,
      byDate('Smith', '+18285550199'),
    );

    expect(outcome).toMatchObject({ status: 'found', byCallerId: true });
    if (outcome.status !== 'found') throw new Error('not found');
    expect(outcome.matches.map((m) => m.stay.reservationID)).toEqual(['1002']);
  });

  it('never reads a web-chat id as a caller ID', () => {
    const rows = [
      stay('1001', [{ first: 'John', last: 'Smith', cell: '8285550101' }]),
      stay('1002', [{ first: 'Mary', last: 'Smyth' }]),
    ];

    expect(
      findReservationsBySpokenName(
        rows,
        byDate('Smith', 'chat-8285550101-a1b2'),
      ).status,
    ).toBe('several');
  });

  it('a first name then narrows several to one', () => {
    const rows = [
      stay('1001', [{ first: 'John', last: 'Smith' }]),
      stay('1002', [{ first: 'Mary', last: 'Smyth' }]),
    ];

    expect(
      findReservationsBySpokenName(rows, byDate('Mary Smith')),
    ).toMatchObject({
      status: 'found',
      matches: [{ stay: { reservationID: '1002' } }],
    });
  });

  it("returns one guest's several stays under the same full name together", () => {
    const rows = [
      stay('1001', [{ first: 'Priya', last: 'Ambalia' }]),
      stay('1002', [{ first: 'Priya', last: 'Ambalia' }]),
    ];

    const outcome = findReservationsBySpokenName(rows, byDate('Balia'));

    expect(outcome.status).toBe('found');
    if (outcome.status !== 'found') throw new Error('not found');
    expect(outcome.matches).toHaveLength(2);
  });

  it.each(['canceled', 'no_show', 'checked_out'])(
    'leaves out a %s stay',
    (status) => {
      const rows = [
        stay('1001', [{ first: 'Priya', last: 'Ambalia' }], { status }),
      ];

      expect(findReservationsBySpokenName(rows, byDate('Ambalia'))).toEqual({
        status: 'none',
      });
    },
  );

  it.each(['not_confirmed', 'checked_in'])('keeps a %s stay', (status) => {
    const rows = [
      stay('1001', [{ first: 'Priya', last: 'Ambalia' }], { status }),
    ];

    expect(findReservationsBySpokenName(rows, byDate('Balia')).status).toBe(
      'found',
    );
  });

  it("leaves out a sister property's stay and one leaving another day", () => {
    const rows = [
      stay('1001', [{ first: 'Priya', last: 'Ambalia' }], {
        propertyID: '318684',
      }),
      stay('1002', [{ first: 'Priya', last: 'Ambalia' }], {
        endDate: '2026-11-13',
      }),
    ];

    expect(findReservationsBySpokenName(rows, byDate('Ambalia'))).toEqual({
      status: 'none',
    });
  });

  it('narrows by the reservation id or OTA number ending', () => {
    const rows = [
      stay('7981590936973', [{ first: 'Priya', last: 'Ambalia' }], {
        endDate: '2026-12-01',
      }),
      stay('7981590931111', [{ first: 'Ravi', last: 'Ambalia' }], {
        endDate: '2026-12-01',
        thirdPartyIdentifier: 'HX-55-2222',
      }),
    ];

    const outcome = findReservationsBySpokenName(rows, {
      spokenName: 'Balia',
      propertyID: PROPERTY_ID,
      reservationIdLastFour: '2222',
    });

    expect(outcome).toMatchObject({
      status: 'found',
      matches: [{ stay: { reservationID: '7981590931111' } }],
    });
  });

  it('finds nothing for an id ending with no letters or digits', () => {
    const rows = [stay('1001', [{ first: 'Priya', last: 'Ambalia' }])];

    expect(
      findReservationsBySpokenName(rows, {
        spokenName: 'Ambalia',
        propertyID: PROPERTY_ID,
        reservationIdLastFour: ' -- ',
      }),
    ).toEqual({ status: 'none' });
  });

  it.each(['', '   '])(
    'ignores a blank id ending (%j), as a voice tool sends when the guest gave none',
    (blank) => {
      const rows = [
        stay('1001', [{ first: 'Alan', last: 'Turing' }]),
        stay('1002', [{ first: 'Zachary', last: 'Strable' }]),
      ];

      const outcome = findReservationsBySpokenName(rows, {
        ...byDate('Sprable'),
        reservationIdLastFour: blank,
      });

      expect(outcome).toMatchObject({ status: 'found' });
      if (outcome.status !== 'found') throw new Error('not found');
      expect(outcome.matches.map((m) => m.stay.reservationID)).toEqual([
        '1002',
      ]);
    },
  );

  it.each([
    ['Zack Sprable', 'Zachary', 'Strable'],
    ['Leah Arnaud', 'Leah', 'Armold'],
    ['Lia Armold', 'Leah', 'Armold'],
    ['Mack Alister', 'Ross', 'McAllister'],
    ['Dave Coggin', 'David', 'Coggins'],
    ['Ginny', 'Ginny', 'Barber'],
  ])(
    'looks again more loosely when no name fits closely: "%s" for %s %s',
    (spoken, first, last) => {
      const rows = [
        stay('1001', [{ first: 'Alan', last: 'Turing' }]),
        stay('1002', [{ first, last }]),
        stay('1003', [{ first: 'Grace', last: 'Hopper' }]),
      ];

      const outcome = findReservationsBySpokenName(rows, byDate(spoken));

      expect(outcome).toMatchObject({ status: 'found' });
      if (outcome.status !== 'found') throw new Error('not found');
      expect(outcome.matches.map((m) => m.stay.reservationID)).toEqual([
        '1002',
      ]);
    },
  );

  it.each(['Taylor', 'Johnson', 'Miller', 'Li'])(
    'finds nothing for an unrelated name ("%s"), even on the loose look',
    (spoken) => {
      const rows = [
        stay('1001', [{ first: 'Zachary', last: 'Strable' }]),
        stay('1002', [{ first: 'Leah', last: 'Armold' }]),
        stay('1003', [{ first: 'Kipp', last: 'Hollingsworth' }]),
      ];

      expect(findReservationsBySpokenName(rows, byDate(spoken))).toEqual({
        status: 'none',
      });
    },
  );

  it('lets a first name pick one of two guests the loose look finds', () => {
    const rows = [
      stay('1001', [{ first: 'Ross', last: 'McAllister' }]),
      stay('1002', [{ first: 'Jane', last: 'McAllister' }]),
    ];

    expect(findReservationsBySpokenName(rows, byDate('Alister')).status).toBe(
      'several',
    );
    const outcome = findReservationsBySpokenName(rows, byDate('Ross Alister'));
    expect(outcome).toMatchObject({ status: 'found' });
    if (outcome.status !== 'found') throw new Error('not found');
    expect(outcome.matches.map((m) => m.stay.reservationID)).toEqual(['1001']);
  });

  it('keeps a close match over a loose one', () => {
    const rows = [
      stay('1001', [{ first: 'Tom', last: 'Arnaud' }]),
      stay('1002', [{ first: 'Leah', last: 'Armold' }]),
    ];

    const outcome = findReservationsBySpokenName(rows, byDate('Leah Armold'));

    expect(outcome).toMatchObject({ status: 'found' });
    if (outcome.status !== 'found') throw new Error('not found');
    expect(outcome.matches.map((m) => m.stay.reservationID)).toEqual(['1002']);
  });

  it('answers several when the loose look fits two different guests', () => {
    const rows = [
      stay('1001', [{ first: 'Ginny', last: 'Barber' }]),
      stay('1002', [{ first: 'Bob', last: 'Barbour' }]),
    ];

    expect(findReservationsBySpokenName(rows, byDate('Barbur')).status).toBe(
      'several',
    );
  });

  it("reads the booking's guestName when Cloudbeds sent no guest details", () => {
    const rows = [
      stay('1001', [], { guestList: undefined, guestName: 'Priya Ambalia' }),
    ];

    expect(findReservationsBySpokenName(rows, byDate('Balia'))).toMatchObject({
      status: 'found',
      matches: [{ guest: { firstName: 'Priya' } }],
    });
  });
});
