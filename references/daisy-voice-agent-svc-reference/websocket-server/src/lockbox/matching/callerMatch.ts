/**
 * Matching a caller to the guest a PMS holds, by phone and by name, for any
 * PMS: inputs are plain strings and the PMS-neutral {@link GuestOnStay}.
 *
 * Two name rules: the lockbox's strict one ({@link isSimilarLastName},
 * {@link isSimilarFullName}), used to release lockbox codes, and the spoken
 * one ({@link isSpokenNameMatch}), which also allows for what speech-to-text
 * does to names ("Balia" for "Ambalia", "Win" for "Nguyen"), used only once
 * a second detail (check-out date, reservation id ending, a phone on file)
 * has narrowed the stays.
 */
/** Fewer digits than this identify no one: a blank, an extension, a typo. */
const MIN_PHONE_DIGITS = 7;
/** Phones compare on their last digits, so a country code or a trunk 0 doesn't matter. */
const COMPARED_PHONE_DIGITS = 10;
/** A part of a several-part last name counts on its own from this many letters ("de", "van" don't). */
const MIN_LAST_NAME_PART_LETTERS = 4;

/** A name heard with its start or end cut off must keep at least this many letters... */
const MIN_AFFIX_LETTERS = 4;
/** ...and at least this share of the longer name's letters. */
const MIN_AFFIX_SHARE = 0.6;
/** Shorter sound keys ("L" for Lee, Lowe, Law) say too little to match on. */
const MIN_PHONETIC_KEY_LENGTH = 2;
/** A first name the caller shortened ("Chris" for "Christopher") keeps at least this many letters. */
const MIN_FIRST_NAME_PREFIX_LETTERS = 3;
/** A caller "number" that is really a web-chat id must never pass for a phone. */
const PHONE_LIKE = /^\+?[\d\s().-]+$/;

/**
 * The loose second look ({@link isLooseSpokenNameMatch}): how alike two names
 * must sound (Jaro-Winkler, 0 to 1). Picked on misheard names from real calls
 * ("Zack Sprable" for Zachary Strable, "Leah Arnaud" for Leah Armold) against
 * 120 common surnames: the names these also pass sound alike ("Stabler" for
 * "Strable", "Barker" for "Barber").
 */
const LOOSE_LAST_NAME = 0.85;
/** A first name said alone must be nearly exact. */
const LOOSE_FIRST_NAME_ONLY = 0.95;
/** A first name this close lets a less sure last name through... */
const LOOSE_FIRST_NAME_STRONG = 0.85;
/** ...as long as the last name is at least this close. */
const LOOSE_LAST_NAME_WEAK = 0.6;
/** Or both names this close. */
const LOOSE_BOTH_NAMES = 0.72;
/** A first name said with a close last name must be at least this close, so "Ross Alister" isn't Jane McAllister. */
const LOOSE_FIRST_NAME_NOT_OTHER = 0.6;
/** Shorter words ("Li", "Jo") say too little for the loose look. */
const MIN_LOOSE_WORD_LETTERS = 3;

const VOWELS = 'aeiou';

/** "Mac" read as "Mc" before 3 or more letters: "MacDonald" and "McDonald" are one name. */
function macAsMc(letters: string): string {
  return letters.replace(/^mac(?=\p{L}{3})/u, 'mc');
}

/**
 * The words of a name as said, split on spaces only, each its letters run
 * together ({@link nameParts}: "O'Brien" is "obrien"), "Mac" read as "Mc".
 */
function spokenWords(name: string): string[] {
  return (name ?? '')
    .split(/\s+/)
    .map((word) => macAsMc(nameParts(word).flat().join('')))
    .filter(Boolean);
}

/** {@link lastNameForms} as text, "Mac" read as "Mc". */
function spokenForms(name: string): string[] {
  return lastNameForms(name).map((letters) => macAsMc(letters.join('')));
}

/**
 * One name is the other with its start or end cut off, as speech-to-text
 * drops a syllable ("Balia" for "Ambalia"): the shorter keeps at least
 * {@link MIN_AFFIX_LETTERS} letters and {@link MIN_AFFIX_SHARE} of the longer.
 */
function isAffixMatch(a: string, b: string): boolean {
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return (
    shorter.length >= MIN_AFFIX_LETTERS &&
    shorter.length / longer.length >= MIN_AFFIX_SHARE &&
    (longer.startsWith(shorter) || longer.endsWith(shorter))
  );
}

function isPhoneticMatch(a: string, b: string): boolean {
  const key = phoneticKey(a);
  return key.length >= MIN_PHONETIC_KEY_LENGTH && key === phoneticKey(b);
}

/**
 * What two phone numbers must share to be the same: their last 10 digits,
 * every other character ignored, so `+1 (828) 268-3803`, `18282683803` and
 * `828.268.3803` are one number. Null for a number with fewer than 7 digits,
 * which never matches anything, a blank one included.
 */
export function phoneMatchKey(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits.length >= MIN_PHONE_DIGITS
    ? digits.slice(-COMPARED_PHONE_DIGITS)
    : null;
}

export function isSamePhone(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const key = phoneMatchKey(a);
  return key !== null && key === phoneMatchKey(b);
}

/**
 * Whether the last name a caller said (`spoken`) can be the one the PMS holds
 * (`onFile`). Both are read as lowercase letters only, accents dropped and
 * spaces, hyphens and apostrophes ignored, then must be equal or a few typos
 * apart (Levenshtein): none when the shorter name has 3 letters or fewer, 1
 * up to 5 letters, 2 beyond. Each part of a name with several parts also
 * counts on its own from 4 letters, on either side, so "Garcia" matches
 * "García López". A blank name never matches.
 */
export function isSimilarLastName(spoken: string, onFile: string): boolean {
  const onFileForms = lastNameForms(onFile);
  return lastNameForms(spoken).some((said) =>
    onFileForms.some(
      (held) =>
        editDistance(said, held) <=
        allowedTypos(Math.min(said.length, held.length)),
    ),
  );
}

/**
 * Whether the "First Last" a caller said (`spoken`) can be the guest the PMS
 * holds as `onFileFirst` and `onFileLast`, allowing for how speech-to-text
 * hears names: a first name a few typos off ("Steven" for "Stephen"), or run
 * into the last name ("Voicetester Tester", "Voicetester"). The spoken last
 * word must be the last name ({@link isSimilarLastName}), unless the whole
 * name is one run-together word ending in it; what comes before, letters
 * only, must then be the first name, or its first word, within the same typo
 * allowance. A first or last name alone never matches.
 */
export function isSimilarFullName(
  spoken: string,
  onFileFirst: string,
  onFileLast: string,
): boolean {
  const words = nameParts(spoken).map((part) => part.join(''));
  const last = nameParts(onFileLast).flat().join('');
  const firstParts = nameParts(onFileFirst);
  if (words.length === 0 || !last || firstParts.length === 0) return false;

  const before: string[] = [];
  const saidLast = words[words.length - 1];
  if (words.length > 1 && isSimilarLastName(saidLast, onFileLast)) {
    const rest = words.slice(0, -1).join('');
    before.push(rest);
    for (const ending of [last, saidLast]) {
      if (rest.length > ending.length && rest.endsWith(ending)) {
        before.push(rest.slice(0, -ending.length));
      }
    }
  }
  const lastWordCount = nameParts(onFileLast).length;
  if (
    lastWordCount > 1 &&
    words.length > lastWordCount &&
    isSimilarLastName(words.slice(-lastWordCount).join(' '), onFileLast)
  ) {
    before.push(words.slice(0, -lastWordCount).join(''));
  }
  const whole = words.join('');
  if (whole.length > last.length && whole.endsWith(last)) {
    before.push(whole.slice(0, -last.length));
  }

  const firstForms = [firstParts.flat(), firstParts[0]];
  return before.some((said) =>
    firstForms.some(
      (held) =>
        editDistance(Array.from(said), held) <=
        allowedTypos(Math.min(said.length, held.length)),
    ),
  );
}

/**
 * How a name sounds, as a short key: Lawrence Philips' Metaphone, with a few
 * changes for names. All initial vowels are "A"; "Mac" is "Mc"; Vietnamese
 * "Nguy…"/"Ngu…" before a vowel is "W" ("Nguyen" sounds "Win") and other
 * initial "Ng" is "N"; "CHR" is "KR" ("Christensen", "Kristensen"); a "Y" not
 * followed by a vowel is a vowel ("Smyth", "Wynn"); and a letter repeating the
 * code of the letter just before it adds nothing ("Schmidt", "Schmit").
 * "Stephen" and "Steven" are both STFN, "Smith" and "Smyth" SM0, "Nguyen",
 * "Win" and "Wynn" WN.
 */
export function phoneticKey(name: string): string {
  const word = spokenWords(name)
    .join('')
    .replace(/^ng(?:uy|yu|u)(?=[aeiou])/, 'w')
    .replace(/^ng/, 'n')
    .replace(/^(?:ae|gn|kn|pn|wr)/, (start) => start[1])
    .replace(/^x/, 's')
    .replace(/^wh/, 'w')
    .replace(/([a-bd-z])\1+/g, '$1');

  const at = (index: number): string => word[index] ?? '';
  const isVowelLetter = (letter: string): boolean =>
    letter !== '' && VOWELS.includes(letter);
  const isVowelAt = (index: number): boolean =>
    isVowelLetter(at(index)) ||
    (at(index) === 'y' && !isVowelLetter(at(index + 1)));
  const isSoftening = (letter: string): boolean =>
    letter !== '' && 'eiy'.includes(letter);

  let key = '';
  let previousCode = '';
  for (let index = 0; index < word.length; index++) {
    const letter = word[index];
    const next = at(index + 1);
    const afterNext = at(index + 2);
    const previous = at(index - 1);
    let code: string;
    if (isVowelAt(index)) {
      code = index === 0 ? 'A' : '';
    } else {
      switch (letter) {
        case 'b':
          code = previous === 'm' && index === word.length - 1 ? '' : 'B';
          break;
        case 'c':
          if (next === 'i' && afterNext === 'a') code = 'X';
          else if (next === 'h')
            code = previous === 's' || afterNext === 'r' ? 'K' : 'X';
          else if (isSoftening(next)) code = previous === 's' ? '' : 'S';
          else code = 'K';
          break;
        case 'd':
          code = next === 'g' && isSoftening(afterNext) ? 'J' : 'T';
          break;
        case 'g':
          if (next === 'h')
            code = index === 0 || isVowelLetter(afterNext) ? 'K' : '';
          else if (
            next === 'n' &&
            (index + 2 === word.length || word.slice(index + 2) === 'ed')
          )
            code = '';
          else code = isSoftening(next) ? 'J' : 'K';
          break;
        case 'h':
          code =
            (previous !== '' && 'csptg'.includes(previous)) ||
            (isVowelLetter(previous) && !isVowelLetter(next))
              ? ''
              : 'H';
          break;
        case 'k':
          code = previous === 'c' ? '' : 'K';
          break;
        case 'p':
          code = next === 'h' ? 'F' : 'P';
          break;
        case 'q':
          code = 'K';
          break;
        case 's':
          code =
            next === 'h' ||
            (next === 'i' && (afterNext === 'o' || afterNext === 'a'))
              ? 'X'
              : 'S';
          break;
        case 't':
          if (next === 'i' && (afterNext === 'o' || afterNext === 'a'))
            code = 'X';
          else if (next === 'h') code = '0';
          else if (next === 'c' && afterNext === 'h') code = '';
          else code = 'T';
          break;
        case 'v':
          code = 'F';
          break;
        case 'w':
          code = isVowelAt(index + 1) ? 'W' : '';
          break;
        case 'x':
          code = 'KS';
          break;
        case 'z':
          code = 'S';
          break;
        default:
          code = letter.toUpperCase();
      }
    }
    if (code !== '' && code !== previousCode) key += code;
    previousCode = code;
  }
  return key;
}

/**
 * Whether a name the caller said (`spoken`) can be the one the PMS holds
 * (`onFile`), allowing for what speech-to-text does to names. Any of:
 * - the lockbox's typo rule ({@link isSimilarLastName}: a few letters off,
 *   none for 3 letters or fewer);
 * - the same letters once accents, spaces, hyphens and apostrophes are
 *   dropped and "Mac" is read as "Mc" ("MacDonald", "McDonald");
 * - one is the other with its start or end cut off, keeping at least 4
 *   letters and 60% of the longer ("Balia", "Ambalia");
 * - the same sound key ({@link phoneticKey}) of at least 2 codes ("Win",
 *   "Nguyen"; "Smith", "Smyth").
 * A name of several words is also compared word by word for words of 4
 * letters or more, as {@link isSimilarLastName} does. A blank name never matches.
 */
export function isSpokenNameWordMatch(spoken: string, onFile: string): boolean {
  if (isSimilarLastName(spoken, onFile)) return true;
  const heldForms = spokenForms(onFile);
  return spokenForms(spoken).some((said) =>
    heldForms.some(
      (held) =>
        said === held ||
        isAffixMatch(said, held) ||
        isPhoneticMatch(said, held),
    ),
  );
}

/**
 * Whether the name a caller said can be this guest's (`onFileFirst`,
 * `onFileLast`) on a lockbox lookup that needs no full name (by booking id,
 * or by the name the booking is under): any word they said, or all of it,
 * being a close spoken match ({@link isSpokenNameWordMatch}: a few letters
 * off, a syllable dropped, or the same sound, "Jaden" for "Jayden") to the
 * guest's first name or last name is enough, whatever order the words came
 * in. The full name agreeing ({@link isSimilarFullName}) matches too. A blank
 * name never matches.
 */
export function isFirstOrLastNameMatch(
  spoken: string,
  onFileFirst: string,
  onFileLast: string,
): boolean {
  const words = spoken
    .split(/\s+/)
    .filter((word) => spokenWords(word).length > 0);
  if (words.length === 0) return false;
  if (isSimilarFullName(spoken, onFileFirst ?? '', onFileLast ?? '')) {
    return true;
  }
  const parts = words.length > 1 ? [...words, words.join(' ')] : words;
  const firstNames = [onFileFirst ?? ''];
  const [firstWord] = (onFileFirst ?? '').trim().split(/\s+/);
  if (firstWord && firstWord !== (onFileFirst ?? '').trim()) {
    firstNames.push(firstWord);
  }
  return parts.some(
    (said) =>
      firstNames.some((first) => isSpokenNameWordMatch(said, first)) ||
      isSpokenNameWordMatch(said, onFileLast ?? ''),
  );
}

type PartAgreement = 'match' | 'compatible' | 'missing' | 'contradicts';

function firstNameAgreement(said: string, onFile: string): PartAgreement {
  if (!spokenWords(said).length || !spokenWords(onFile).length) {
    return 'missing';
  }
  const [saidFirstWord] = spokenWords(said);
  const [heldFirstWord] = spokenWords(onFile);
  if (
    isSpokenNameWordMatch(said, onFile) ||
    isSpokenNameWordMatch(saidFirstWord, heldFirstWord)
  ) {
    return 'match';
  }
  const [shorter, longer] =
    saidFirstWord.length <= heldFirstWord.length
      ? [saidFirstWord, heldFirstWord]
      : [heldFirstWord, saidFirstWord];
  return shorter.length >= MIN_FIRST_NAME_PREFIX_LETTERS &&
    longer.startsWith(shorter)
    ? 'compatible'
    : 'contradicts';
}

export interface SpokenNameMatchOptions {
  /**
   * The caller must have said a first name that agrees with the guest's
   * (a match, or a shortened form such as "Chris"): a last name alone, or a
   * guest with no first name on file, never matches.
   */
  requireFirstName?: boolean;
}

/**
 * Whether the name a caller said can be this guest (`onFileFirst`,
 * `onFileLast`). One word is a last name. With more, the last word (or as
 * many last words as the guest's last name has) is the last name and the rest
 * the first name. It matches when the last name or the first name matches
 * ({@link isSpokenNameWordMatch}) and the other doesn't contradict it: a
 * first name may also be a shortened form ("Chris" for "Christopher"), and
 * either may be missing, on the caller's side or on file. The lockbox's
 * full-name rule ({@link isSimilarFullName}, a first name run into the last
 * name) also matches.
 */
export function isSpokenNameMatch(
  spoken: string,
  onFileFirst: string,
  onFileLast: string,
  options: SpokenNameMatchOptions = {},
): boolean {
  const words = spoken
    .split(/\s+/)
    .filter((word) => spokenWords(word).length > 0);
  if (words.length === 0) return false;
  if (isSimilarFullName(spoken, onFileFirst ?? '', onFileLast ?? '')) {
    return true;
  }

  const lastNameWords = Math.max(1, spokenWords(onFileLast ?? '').length);
  const splits = [...new Set([1, lastNameWords])].filter(
    (count) => count <= words.length,
  );
  return splits.some((count) => {
    // Several words said for a several-word last name compare run together:
    // word by word, "Pedro Lopez" would pass for "Garcia Lopez" on "Lopez".
    const saidLast = words.slice(-count).join(count > 1 ? '' : ' ');
    const heldLast =
      count > 1 ? spokenWords(onFileLast).join('') : (onFileLast ?? '');
    const saidFirst = words.slice(0, -count).join(' ');
    const last: PartAgreement = !spokenWords(onFileLast ?? '').length
      ? 'missing'
      : isSpokenNameWordMatch(saidLast, heldLast)
        ? 'match'
        : 'contradicts';
    const first = firstNameAgreement(saidFirst, onFileFirst ?? '');
    if (
      options.requireFirstName &&
      first !== 'match' &&
      first !== 'compatible'
    ) {
      return false;
    }
    return (
      last !== 'contradicts' &&
      first !== 'contradicts' &&
      (last === 'match' || first === 'match')
    );
  });
}

/**
 * A looser look than {@link isSpokenNameMatch}, for when that finds no stay:
 * speech-to-text can get several letters of a name wrong ("Zack Sprable" for
 * Zachary Strable, "Leah Arnaud" for Leah Armold, "Mack Alister" for
 * McAllister). Words compare by how alike their letters are (Jaro-Winkler):
 * the words run together close to the last name, or a close last name with a
 * first name that isn't someone else's, or a close first name with a less
 * sure last name, or both fairly close; a first name said alone must be
 * nearly exact. Use it only on stays a second detail already narrowed, and
 * only when it leaves one guest: the caller still has to pass the 6-digit
 * check before hearing anything.
 */
export function isLooseSpokenNameMatch(
  spoken: string,
  onFileFirst: string,
  onFileLast: string,
): boolean {
  const words = spokenWords(spoken).filter(
    (word) => word.length >= MIN_LOOSE_WORD_LETTERS,
  );
  if (words.length === 0) return false;
  const [heldFirst = ''] = spokenWords(onFileFirst ?? '');
  const heldLast = spokenWords(onFileLast ?? '').join('');
  const lastScore = (said: string) =>
    heldLast ? jaroWinkler(said, heldLast) : 0;
  const firstScore = (said: string) =>
    heldFirst ? jaroWinkler(said, heldFirst) : 0;

  if (words.length === 1) {
    const [word] = words;
    return (
      lastScore(word) >= LOOSE_LAST_NAME ||
      firstScore(word) >= LOOSE_FIRST_NAME_ONLY
    );
  }
  // Several words can be one last name heard in pieces ("Mack Alister").
  if (lastScore(words.join('')) >= LOOSE_LAST_NAME) return true;
  const first = firstScore(words[0]);
  const last = Math.max(
    lastScore(words.slice(1).join('')),
    lastScore(words[words.length - 1]),
  );
  return (
    (last >= LOOSE_LAST_NAME && first >= LOOSE_FIRST_NAME_NOT_OTHER) ||
    (first >= LOOSE_FIRST_NAME_STRONG && last >= LOOSE_LAST_NAME_WEAK) ||
    (first >= LOOSE_BOTH_NAMES && last >= LOOSE_BOTH_NAMES)
  );
}

/**
 * Whether the caller said the guest's name exactly (letters only, accents,
 * case and "Mac"/"Mc" aside): the last name alone, or first and last name.
 */
export function isExactSpokenName(
  spoken: string,
  onFileFirst: string,
  onFileLast: string,
): boolean {
  const said = spokenWords(spoken).join('');
  const last = spokenWords(onFileLast ?? '').join('');
  if (!said || !last) return false;
  return (
    said === last ||
    said === spokenWords(`${onFileFirst ?? ''} ${onFileLast}`).join('')
  );
}

/** The same person by name: first and last name equal once read as {@link isExactSpokenName} reads them. */
export function guestNameKey(first: string, last: string): string {
  const firstKey = spokenWords(first ?? '').join('');
  const lastKey = spokenWords(last ?? '').join('');
  return firstKey && lastKey ? `${firstKey} ${lastKey}` : '';
}

/** A guest on a stay as any PMS holds them, for {@link findStaysBySpokenName}. */
export interface GuestOnStay {
  firstName: string;
  lastName: string;
  isMainGuest?: boolean;
  /** The guest's phone numbers on file. */
  phones?: string[];
}

/** A stay (whatever the PMS returned for it) and its guests. */
export interface StayGuests<Stay> {
  stay: Stay;
  guests: GuestOnStay[];
}

export interface SpokenNameStayMatch<Stay> {
  stay: Stay;
  /** The guest whose name fits: one named exactly, else the main guest, else the first. */
  guest: GuestOnStay;
  /** That guest's name equals the one said ({@link isExactSpokenName}). */
  exactName: boolean;
  /** {@link guestNameKey} of that guest: two matches with the same key are one person by name. */
  guestKey: string;
  /** A guest on the stay has the caller ID as a phone number. */
  callerIdOnStay: boolean;
}

export type SpokenNameStaysOutcome<Stay> =
  /** Every match is one guest: one stay, or several stays under one full name. */
  | {
      status: 'found';
      matches: SpokenNameStayMatch<Stay>[];
      /** Several guests fit the name, and the caller ID picked this one. */
      byCallerId: boolean;
    }
  /** Different guests on different stays fit the name, and the caller ID didn't pick one. */
  | { status: 'several'; matches: SpokenNameStayMatch<Stay>[] }
  | { status: 'none' };

/**
 * The stays, among those a second detail already narrowed (a check-out date,
 * a reservation id ending), with a guest (any guest, not only the main one)
 * whose name fits the spoken one ({@link isSpokenNameMatch}). When different
 * guests fit, the caller ID picks the one whose stay has it, if only one does.
 */
export function findStaysBySpokenName<Stay>(
  stays: StayGuests<Stay>[],
  spokenName: string,
  callerPhone?: string,
  isNameMatch: (
    spoken: string,
    onFileFirst: string,
    onFileLast: string,
  ) => boolean = isSpokenNameMatch,
): SpokenNameStaysOutcome<Stay> {
  const caller =
    callerPhone && PHONE_LIKE.test(callerPhone.trim())
      ? callerPhone
      : undefined;
  const matches: SpokenNameStayMatch<Stay>[] = [];
  for (const { stay, guests } of stays) {
    const named = guests.filter((guest) =>
      isNameMatch(spokenName, guest.firstName, guest.lastName),
    );
    if (named.length === 0) continue;
    const exact = named.filter((guest) =>
      isExactSpokenName(spokenName, guest.firstName, guest.lastName),
    );
    const guest =
      exact[0] ?? named.find((candidate) => candidate.isMainGuest) ?? named[0];
    matches.push({
      stay,
      guest,
      exactName: exact.length > 0,
      guestKey: guestNameKey(guest.firstName, guest.lastName),
      callerIdOnStay:
        !!caller &&
        guests.some((candidate) =>
          (candidate.phones ?? []).some((phone) => isSamePhone(caller, phone)),
        ),
    });
  }

  if (matches.length === 0) return { status: 'none' };
  if (isOneGuest(matches)) {
    return { status: 'found', matches, byCallerId: false };
  }
  const onCallerId = matches.filter((match) => match.callerIdOnStay);
  if (onCallerId.length > 0 && isOneGuest(onCallerId)) {
    return { status: 'found', matches: onCallerId, byCallerId: true };
  }
  return { status: 'several', matches };
}

/** One stay, or several whose matched guests have the same full name. */
function isOneGuest<Stay>(matches: SpokenNameStayMatch<Stay>[]): boolean {
  const [first] = matches;
  return (
    matches.length === 1 ||
    (first.guestKey !== '' &&
      matches.every((match) => match.guestKey === first.guestKey))
  );
}

/** Lowercase letters only, accents dropped, one array of letters per word. */
function nameParts(name: string): string[][] {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter(Boolean)
    .map((part) => Array.from(part));
}

function lastNameForms(name: string): string[][] {
  const parts = nameParts(name);
  const whole = parts.flat();
  if (whole.length === 0) return [];
  return parts.length > 1
    ? [
        whole,
        ...parts.filter((part) => part.length >= MIN_LAST_NAME_PART_LETTERS),
      ]
    : [whole];
}

function allowedTypos(letters: number): number {
  if (letters <= 3) return 0;
  return letters <= 5 ? 1 : 2;
}

/** Insertions, deletions and substitutions, letter by letter. */
function editDistance(a: string[], b: string[]): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length];
}

/** Jaro-Winkler similarity of two words: 1 when equal, 0 when nothing lines up. */
function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const window = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const aMatched = new Array<boolean>(a.length).fill(false);
  const bMatched = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    const end = Math.min(b.length, i + window + 1);
    for (let j = Math.max(0, i - window); j < end; j++) {
      if (!bMatched[j] && a[i] === b[j]) {
        aMatched[i] = true;
        bMatched[j] = true;
        matches++;
        break;
      }
    }
  }
  if (matches === 0) return 0;
  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!aMatched[i]) continue;
    while (!bMatched[k]) k++;
    if (a[i] !== b[k]) transpositions++;
    k++;
  }
  const jaro =
    (matches / a.length +
      matches / b.length +
      (matches - transpositions / 2) / matches) /
    3;
  let prefix = 0;
  while (prefix < 4 && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}
