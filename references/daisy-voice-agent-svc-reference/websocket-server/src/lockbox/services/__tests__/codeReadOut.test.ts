/* global describe, expect, it */
import { codeReadOut, withCodeReadOut } from '../codeReadOut';

describe('codeReadOut', () => {
  it('reads an 8-digit code as two halves of four', () => {
    expect(codeReadOut('71724366')).toBe(
      'seven... one... seven... two... and the last four: four... three... six... six...',
    );
  });

  it('reads a short code in one go, with star and pound as words', () => {
    expect(codeReadOut('*4821')).toBe('star... four... eight... two... one...');
    expect(codeReadOut('#12')).toBe('pound... one... two...');
  });

  it('puts the extra character in the first half of an odd-length code', () => {
    expect(codeReadOut('1234567')).toBe(
      'one... two... three... four... and the last three: five... six... seven...',
    );
  });

  it('reads zero as "zero" and letters as capitals, ignoring spaces and dashes', () => {
    expect(codeReadOut('09 a-1b2c')).toBe(
      'zero... nine... A... one... and the last three: B... two... C...',
    );
  });

  it('returns an empty string for a code with a character it cannot read out safely', () => {
    expect(codeReadOut('12/34')).toBe('');
    expect(codeReadOut('12.34')).toBe('');
  });

  it('returns an empty string for an empty code', () => {
    expect(codeReadOut('')).toBe('');
    expect(codeReadOut(' - ')).toBe('');
  });

  describe('withCodeReadOut', () => {
    it('adds the read-out at the top level and to every box, keeping every other field', () => {
      expect(
        withCodeReadOut({
          success: true,
          lockbox_number: '4',
          code: '*1212',
          note: 'owes $40 for parking',
          lockboxes: [
            {
              lockbox_number: '4',
              room_number: '12',
              code: '*1212',
              note: 'owes $40 for parking',
            },
            { lockbox_number: '6', room_number: '14', code: '1414' },
          ],
        }),
      ).toEqual({
        success: true,
        lockbox_number: '4',
        code: '*1212',
        code_read_out: 'star... one... two... one... two...',
        note: 'owes $40 for parking',
        lockboxes: [
          {
            lockbox_number: '4',
            room_number: '12',
            code: '*1212',
            note: 'owes $40 for parking',
            code_read_out: 'star... one... two... one... two...',
          },
          {
            lockbox_number: '6',
            room_number: '14',
            code: '1414',
            code_read_out: 'one... four... one... four...',
          },
        ],
      });
    });
  });
});
