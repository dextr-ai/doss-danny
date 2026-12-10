import { LockboxCodeResult } from '../types';

const DIGIT_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
];

const COUNT_WORDS = [
  '',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
];

/** Codes at least this long are read in two halves. */
const SPLIT_FROM_LENGTH = 6;

function characterWord(character: string): string {
  if (/[0-9]/.test(character)) return DIGIT_WORDS[Number(character)];
  if (character === '*') return 'star';
  if (character === '#') return 'pound';
  return character.toUpperCase();
}

function readCharacters(characters: string[]): string {
  return characters
    .map((character) => `${characterWord(character)}...`)
    .join(' ');
}

/**
 * A lockbox code written out for the voice agent to say word for word, e.g.
 * "71724366" -> "seven... one... seven... two... and the last four: four...
 * three... six... six...". Voice agents must read this instead of the code
 * itself: when a caller asks for a repeat, the model otherwise copies the
 * digits from the transcript of its own earlier speech, which can have an
 * extra or missing digit (The Marlo, Nov 26). Spaces and dashes are
 * treated as formatting and skipped. Returns '' for an empty code, or for one
 * with any other character (such as "/"), whose meaning can't be read out
 * safely: the agent then reads `code` itself.
 */
export function codeReadOut(code: string): string {
  const compact = code.replace(/[\s-]/g, '');
  if (!/^[0-9A-Za-z*#]+$/.test(compact)) return '';
  const characters = [...compact];
  if (characters.length < SPLIT_FROM_LENGTH) return readCharacters(characters);
  const firstHalf = characters.slice(0, Math.ceil(characters.length / 2));
  const lastHalf = characters.slice(firstHalf.length);
  const count = COUNT_WORDS[lastHalf.length] ?? String(lastHalf.length);
  return `${readCharacters(firstHalf)} and the last ${count}: ${readCharacters(lastHalf)}`;
}

/** A found lockbox answer with each code also written out ({@link codeReadOut}). */
export function withCodeReadOut(
  result: Extract<LockboxCodeResult, { success: true }>,
): Extract<LockboxCodeResult, { success: true }> {
  return {
    ...result,
    code_read_out: codeReadOut(result.code),
    lockboxes: result.lockboxes.map((box) => ({
      ...box,
      code_read_out: codeReadOut(box.code),
    })),
  };
}
