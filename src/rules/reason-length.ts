import { MIN_REASON_LENGTH } from '../constants/min-reason-length.constant';

/**
 * The reason length in visible characters: graphemes (an emoji, including joined
 * ZWJ sequences like "family", and a letter with an accent are one character, not
 * two to eleven UTF-16 units), and only those that contain a visible symbol:
 * a letter, a digit, a punctuation mark or a symbol. Spaces (including in the middle),
 * zero-width characters, control characters and empty "fillers" that
 * look like a space but count as a letter or a symbol (U+115F, U+1160, U+3164,
 * U+FFA0 of Hangul, U+2800 blank Braille) do not count: 30 such characters are an empty
 * reason, not thirty characters.
 */
export class ReasonLength {
  private static readonly SEGMENTER = new Intl.Segmenter('ru', { granularity: 'grapheme' });

  private static readonly VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;

  private static readonly BLANK = /[ᅟᅠㅤﾠ⠀]/gu;

  public static of(reason: string): number {
    let count = 0;
    for (const { segment } of ReasonLength.SEGMENTER.segment(reason)) {
      if (ReasonLength.VISIBLE.test(segment.replace(ReasonLength.BLANK, ''))) {
        count += 1;
      }
    }
    return count;
  }

  /** A string with a reason of at least {@link MIN_REASON_LENGTH} visible characters. */
  public static isEnough(reason: unknown): reason is string {
    return typeof reason === 'string' && ReasonLength.of(reason) >= MIN_REASON_LENGTH;
  }
}
