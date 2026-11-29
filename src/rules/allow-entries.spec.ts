import { MIN_REASON_LENGTH } from '../constants/min-reason-length.constant';
import { AllowEntries } from './allow-entries';
import { ReasonLength } from './reason-length';

const char = (code: number): string => String.fromCodePoint(code);

describe('AllowEntries', () => {
  it('the reason length boundary: 30 characters is an allowance, 29 is not; spaces at the edges do not count', () => {
    expect(MIN_REASON_LENGTH).toBe(30);
    const exact = 'a'.repeat(30);
    const short = 'a'.repeat(29);
    expect(AllowEntries.isAllowed({ x: exact }, 'x')).toBe(true);
    expect(AllowEntries.isAllowed({ x: short }, 'x')).toBe(false);
    expect(AllowEntries.isAllowed({ x: `   ${short}   ` }, 'x')).toBe(false);
    const audit = (reason: string): string[] =>
      AllowEntries.audit('source', 'sources', { x: reason }, 'deps-guard.json', () => true).map(
        (finding) => finding.verdict,
      );
    expect(audit(exact)).toEqual([]);
    expect(audit(short)).toEqual(['violation']);
    expect(audit(`   ${short}   `)).toEqual(['violation']);
  });

  it.each([
    ['15 emoji (30 UTF-16 units)', char(0x1f512).repeat(15), 15],
    ['15 letters with a combining acute accent', `e${char(0x301)}`.repeat(15), 15],
    ['30 zero-width spaces', char(0x200b).repeat(30), 0],
    ['30 no-break spaces', char(0xa0).repeat(30), 0],
    ['control characters', `${char(1)}${'a'.repeat(29)}`, 29],
    [
      '10 "family" emoji (ZWJ sequences) and 19 letters',
      `${[0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467, 0x200d, 0x1f466].map(char).join('').repeat(10)}${'a'.repeat(19)}`,
      29,
    ],
    ['30 Hangul fillers U+3164', char(0x3164).repeat(30), 0],
    ['30 halfwidth fillers U+FFA0', char(0xffa0).repeat(30), 0],
    ['30 blank Braille characters U+2800', char(0x2800).repeat(30), 0],
    ['fillers U+115F and U+1160', `${char(0x115f)}${char(0x1160)}`.repeat(15), 0],
    ['spaces in the middle', 'a '.repeat(29), 29],
    ['ideographic space U+3000', `${char(0x3000)}a`.repeat(29), 29],
    ['only combining marks', char(0x301).repeat(30), 0],
  ])('the reason length is visible characters: %s', (_name, reason, expected) => {
    expect(ReasonLength.of(reason)).toBe(expected);
    expect(AllowEntries.isAllowed({ x: reason }, 'x')).toBe(false);
  });

  it('visible characters of different classes count: letters, digits, punctuation, emoji', () => {
    expect(ReasonLength.of(`a1.+${char(0x1f512)}`)).toBe(5);
    expect(AllowEntries.isAllowed({ x: `${'a'.repeat(25)}${char(0x2800)}1.+${char(0x1f512)}b` }, 'x')).toBe(
      true,
    );
  });

  it('a subject named like an Object.prototype property is neither an allowance nor a crash', () => {
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(AllowEntries.isAllowed({}, name)).toBe(false);
    }
    expect(
      AllowEntries.isAllowed(
        JSON.parse('{"__proto__": "a long enough reason for the package allowance"}'),
        '__proto__',
      ),
    ).toBe(true);
  });
});
