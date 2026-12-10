/* global describe, expect, it */
import {
  findStaysBySpokenName,
  guestNameKey,
  isExactSpokenName,
  isFirstOrLastNameMatch,
  isSimilarFullName,
  isSimilarLastName,
  isSpokenNameMatch,
  isSpokenNameWordMatch,
  phoneticKey,
} from '@/lockbox/matching/callerMatch';

describe('phoneticKey', () => {
  it.each([
    ['Stephen', 'Steven', 'STFN'],
    ['Smith', 'Smyth', 'SM0'],
    ['Nguyen', 'Win', 'WN'],
    ['Wynn', 'Win', 'WN'],
    ['MacDonald', 'McDonald', 'MKTNLT'],
    ['Schmidt', 'Schmit', 'SKMT'],
    ['Christensen', 'Kristensen', 'KRSTNSN'],
    ['Phillips', 'Philips', 'FLPS'],
  ])('gives %s and %s the same key', (a, b, key) => {
    expect(phoneticKey(a)).toBe(key);
    expect(phoneticKey(b)).toBe(key);
  });

  it('reads accents, case, hyphens and apostrophes away', () => {
    expect(phoneticKey("O'Brien")).toBe(phoneticKey('obrien'));
    expect(phoneticKey('Núñez')).toBe(phoneticKey('NUNEZ'));
  });

  it('is blank for a name with no letters', () => {
    expect(phoneticKey(' - ')).toBe('');
  });
});

describe('isSpokenNameWordMatch', () => {
  it.each([
    ['Balia', 'Ambalia', 'a syllable dropped at the start'],
    ['Ambal', 'Ambalia', 'a syllable dropped at the end'],
    ['Steven', 'Stephen', 'the same sound'],
    ['McDonald', 'MacDonald', 'Mc for Mac'],
    ['Mc Donald', 'MacDonald', 'Mc for Mac, with a space'],
    ['Win', 'Nguyen', 'how Nguyen is said'],
    ['Smith', 'Smyth', 'a letter off'],
    ['Lovelase', 'Lovelace', 'a typo'],
    ['Garcia', 'García López', 'one part of a two-part name'],
    ["O'Brien", 'OBrien', 'an apostrophe'],
    ['nunez', 'Núñez', 'accents'],
  ])('matches %s for %s (%s)', (spoken, onFile) => {
    expect(isSpokenNameWordMatch(spoken, onFile)).toBe(true);
  });

  it.each([
    ['Brown', 'Green'],
    ['Jones', 'James'],
    ['Hall', 'Paul'],
    ['Bell', 'Hill'],
    // ≤3 letters: exact or the same sound only.
    ['Lee', 'Li'],
    ['Ng', 'Nguyen'],
    // A cut-off name must keep 4 letters and 60% of the longer one.
    ['Bali', 'Ambalia'],
    ['Smith', 'Blacksmithing'],
    ['', 'Smith'],
    ['Smith', ''],
  ])('does not match %j for %j', (spoken, onFile) => {
    expect(isSpokenNameWordMatch(spoken, onFile)).toBe(false);
  });
});

describe('isSpokenNameMatch', () => {
  it('takes one word as the last name', () => {
    expect(isSpokenNameMatch('Balia', 'Priya', 'Ambalia')).toBe(true);
    expect(isSpokenNameMatch('Priya', 'Priya', 'Ambalia')).toBe(false);
  });

  it('matches a full name with both parts heard off', () => {
    expect(isSpokenNameMatch('Steven Smyth', 'Stephen', 'Smith')).toBe(true);
    expect(isSpokenNameMatch('Priya Balia', 'Priya', 'Ambalia')).toBe(true);
  });

  it('refuses a full name whose first name contradicts the guest', () => {
    expect(isSpokenNameMatch('John Balia', 'Priya', 'Ambalia')).toBe(false);
  });

  it('refuses a full name whose last name contradicts the guest', () => {
    expect(isSpokenNameMatch('Priya Brown', 'Priya', 'Green')).toBe(false);
  });

  it('accepts a shortened first name', () => {
    expect(isSpokenNameMatch('Chris Smith', 'Christopher', 'Smith')).toBe(true);
  });

  it('accepts a guest with no first name on file when the last name matches', () => {
    expect(isSpokenNameMatch('John Smith', '', 'Smith')).toBe(true);
  });

  it('compares a several-word last name run together, not word by word', () => {
    expect(
      isSpokenNameMatch('Maria Garcia Lopez', 'Maria', 'García López'),
    ).toBe(true);
    expect(isSpokenNameMatch('Garcia Lopez', 'Maria', 'García López')).toBe(
      true,
    );
    expect(isSpokenNameMatch('Pedro Lopez', 'Maria', 'Garcia Lopez')).toBe(
      false,
    );
  });

  it('keeps the lockbox rule for a first name run into the last name', () => {
    expect(isSpokenNameMatch('Voicetester', 'Voice', 'Tester')).toBe(true);
  });

  describe('with requireFirstName', () => {
    const options = { requireFirstName: true };

    it('refuses a last name alone', () => {
      expect(isSpokenNameMatch('Lovelace', 'Ada', 'Lovelace', options)).toBe(
        false,
      );
    });

    it('refuses a guest with no first name on file', () => {
      expect(isSpokenNameMatch('Ada Lovelace', '', 'Lovelace', options)).toBe(
        false,
      );
    });

    it('accepts a full name heard off', () => {
      expect(isSpokenNameMatch('Ada Velace', 'Ada', 'Lovelace', options)).toBe(
        true,
      );
    });
  });

  it('never matches a blank name', () => {
    expect(isSpokenNameMatch('  ', 'Ada', 'Lovelace')).toBe(false);
  });
});

describe('isExactSpokenName', () => {
  it('is the last name alone, or first and last name, letters only', () => {
    expect(isExactSpokenName('McDonald', 'Ann', 'MacDonald')).toBe(true);
    expect(isExactSpokenName('ann mac-donald', 'Ann', 'MacDonald')).toBe(true);
    expect(isExactSpokenName('Balia', 'Priya', 'Ambalia')).toBe(false);
  });
});

describe('guestNameKey', () => {
  it('is blank without both names', () => {
    expect(guestNameKey('Priya', '')).toBe('');
    expect(guestNameKey('Priya', 'Ambalia')).toBe(
      guestNameKey('PRIYA', 'Ambalia'),
    );
  });
});

describe('the lockbox name rules stay strict', () => {
  it('still refuses what only the spoken-name matcher accepts', () => {
    expect(isSimilarLastName('Balia', 'Ambalia')).toBe(false);
    expect(isSimilarLastName('Win', 'Nguyen')).toBe(false);
    expect(isSimilarFullName('Priya Balia', 'Priya', 'Ambalia')).toBe(false);
  });
});

describe('isFirstOrLastNameMatch (by booking id, or by the name the booking is under)', () => {
  it('matches a short first word of a two-word first name with a misheard last name', () => {
    expect(
      isFirstOrLastNameMatch('Jo Shibilsky', 'Jo Ellen', 'Przybylski'),
    ).toBe(true);
    expect(
      isFirstOrLastNameMatch('Al Shibilsky', 'Jo Ellen', 'Przybylski'),
    ).toBe(false);
  });

  // The real call: speech-to-text heard an OTA guest's last name as another.
  it('accepts a close first name when the last name was misheard', () => {
    expect(
      isFirstOrLastNameMatch('Jaden Shibilsky', 'Jayden', 'Przybylski'),
    ).toBe(true);
  });

  it.each([
    ['the full name', 'Jayden Przybylski'],
    ['a close last name with another first name', 'Jordan Przybylsky'],
    ['the first name alone', 'Jayden'],
    ['a close first name alone', 'Jaden'],
    ['the last name alone', 'Przybylski'],
    ['a first name run into the last', 'Jaydenprzybylski'],
    ['the last name said first', 'Przybylski Jayden'],
    [
      'the first name with a misheard last name, said last first',
      'Shibilsky Jaden',
    ],
  ])('accepts %s (%j)', (_, spoken) => {
    expect(isFirstOrLastNameMatch(spoken, 'Jayden', 'Przybylski')).toBe(true);
  });

  it.each([
    ['a different name', 'John Smith'],
    ['a different single word', 'Smith'],
    ['the misheard last name alone', 'Shibilsky'],
    ['a blank name', '  '],
  ])('refuses %s (%j)', (_, spoken) => {
    expect(isFirstOrLastNameMatch(spoken, 'Jayden', 'Przybylski')).toBe(false);
  });

  it('reads a several-part last name the way the last-name rule does', () => {
    expect(isFirstOrLastNameMatch('Maria Lopez', 'Ana', 'García López')).toBe(
      true,
    );
  });

  it('keeps short names exact, so "Any" is not "Ada"', () => {
    expect(isFirstOrLastNameMatch('Any Guest', 'Ada', 'Lovelace')).toBe(false);
  });
});

describe('findStaysBySpokenName (PMS-neutral)', () => {
  const stays = [
    {
      stay: 'A',
      guests: [
        { firstName: 'Priya', lastName: 'Ambalia', isMainGuest: true },
        {
          firstName: 'Ravi',
          lastName: 'Ambalia',
          phones: ['+1 (828) 555-0101'],
        },
      ],
    },
    { stay: 'B', guests: [{ firstName: 'John', lastName: 'Brown' }] },
  ];

  it('finds the stay of the guest whose name was misheard', () => {
    const outcome = findStaysBySpokenName(stays, 'Priya Balia');
    expect(outcome).toMatchObject({
      status: 'found',
      byCallerId: false,
      matches: [{ stay: 'A', guest: { firstName: 'Priya' }, exactName: false }],
    });
  });

  it('prefers the main guest when a last name alone fits several guests on one stay', () => {
    expect(findStaysBySpokenName(stays, 'Ambalia')).toMatchObject({
      status: 'found',
      matches: [{ stay: 'A', guest: { firstName: 'Priya' }, exactName: true }],
    });
  });

  it('lets the caller ID pick between different guests, and never a chat id', () => {
    const twoGuests = [
      {
        stay: 'A',
        guests: [
          { firstName: 'Ravi', lastName: 'Ambalia', phones: ['8285550101'] },
        ],
      },
      { stay: 'C', guests: [{ firstName: 'Mina', lastName: 'Ambalia' }] },
    ];
    expect(
      findStaysBySpokenName(twoGuests, 'Ambalia', '+18285550101'),
    ).toMatchObject({
      status: 'found',
      byCallerId: true,
      matches: [{ stay: 'A' }],
    });
    expect(
      findStaysBySpokenName(twoGuests, 'Ambalia', 'chat-8285550101').status,
    ).toBe('several');
  });

  it('finds nothing for a different name', () => {
    expect(findStaysBySpokenName(stays, 'Garcia')).toEqual({ status: 'none' });
  });
});
