import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { InputUnreadableError } from '../input-unreadable.error';

/**
 * Top-level keys of the project's `.npmrc` and `.yarnrc`, the way the manager
 * reads them. ONLY the keys `wanted` accepted are read: the same files
 * hold registry tokens, the other lines are not parsed and are not
 * output anywhere. A repeated key: the last one wins.
 *
 * `.npmrc` is the ini format (the `ini` package, read by npm, pnpm before 11 and yarn 1):
 * lines are split by both CR and LF; a comment is a line starting with `;`/`#` and the tail
 * of a value after an unescaped `;`/`#`; the key and the value without spaces at the
 * edges, in quotes without the quotes; a key without `=` is `true`.
 * `.yarnrc` is the yarn 1 format: `key value`, the key and the value in quotes or
 * without, the key may have `--`, the tail is a `#` comment.
 *
 * A needed key that managers read differently or that was not parsed is
 * refused with {@link InputUnreadableError}, not guessed: in `.npmrc`, after a
 * section header `[…]` (npm and pnpm before 11 do not see it at the top level,
 * pnpm 12 takes it) and with the array suffix `[]`; in `.yarnrc`, an indented line
 * (yarn does not count a nested key as a setting) and a line not in the format.
 */
export class RcFile {
  public static read(
    root: string,
    file: '.npmrc' | '.yarnrc',
    wanted: (key: string) => boolean,
  ): Map<string, { value: string; line: number }> {
    const path = join(root, file);
    return existsSync(path) ? RcFile.parse(readFileSync(path, 'utf8'), file, wanted) : new Map();
  }

  public static parse(
    text: string,
    file: '.npmrc' | '.yarnrc',
    wanted: (key: string) => boolean,
  ): Map<string, { value: string; line: number }> {
    const found = new Map<string, { value: string; line: number }>();
    let section: string | undefined;
    // Managers drop a BOM at the start of the file (yarn 1 explicitly, npm ini by trimming the key):
    // in .yarnrc it would otherwise read as an indent, and the first line as a nested key.
    text
      .replace(/^\uFEFF/, '')
      .split(/\r\n|\r|\n/)
      .forEach((raw, index) => {
        const line = index + 1;
        if (file === '.npmrc' && /^\s*\[/.test(raw)) {
          section = raw.trim();
          return;
        }
        const entry = file === '.npmrc' ? RcFile.iniEntry(raw) : RcFile.yarnEntry(raw);
        if (entry === undefined || !wanted(entry.key.replace(/\[\]$/, ''))) {
          return;
        }
        const refuse = (detail: string): never => {
          throw new InputUnreadableError(file, `${entry.key}: ${detail}`, line);
        };
        if (section !== undefined) {
          refuse(
            `key in section ${section}: npm and pnpm before 11 do not read it, pnpm 12 does; move it above the sections`,
          );
        }
        if (entry.key.endsWith('[]')) {
          refuse('array key "[]": the setting value is not single; write it as one line without "[]"');
        }
        if (entry.nested) {
          refuse(
            'an indented line is a nested key, yarn does not count it as a setting; remove the indent or the line',
          );
        }
        if (entry.value === undefined) {
          refuse('line not parsed (expected "key value")');
        }
        found.set(entry.key, { value: entry.value as string, line });
      });
    return found;
  }

  /** An ini line: `key = value`; a comment and an empty line give `undefined`. */
  private static iniEntry(raw: string): { key: string; value: string; nested: boolean } | undefined {
    if (/^\s*(?:[;#]|$)/.test(raw)) {
      return undefined;
    }
    const at = raw.indexOf('=');
    const key = RcFile.iniValue(at < 0 ? raw : raw.slice(0, at));
    return { key, value: at < 0 ? 'true' : RcFile.iniValue(raw.slice(at + 1)), nested: false };
  }

  /** An ini value: in quotes, the contents; otherwise up to an unescaped `;`/`#`; `\;` `\#` `\\` are characters. */
  private static iniValue(text: string): string {
    const value = text.trim();
    const quoted = /^"(.*)"$/.exec(value) ?? /^'(.*)'$/.exec(value);
    if (quoted !== null) {
      if (value.startsWith("'")) {
        return quoted[1] as string;
      }
      try {
        return String(JSON.parse(value));
      } catch {
        return value;
      }
    }
    let result = '';
    for (let index = 0; index < value.length; index += 1) {
      const char = value[index] as string;
      if (char === ';' || char === '#') {
        break;
      }
      if (char === '\\') {
        const next = value[index + 1];
        result += next !== undefined && ';#\\'.includes(next) ? next : `\\${next ?? ''}`;
        index += 1;
        continue;
      }
      result += char;
    }
    return result.trim();
  }

  /**
   * A `.yarnrc` line: `[--]key value [# comment]`. Not in the format gives
   * `value: undefined` (the caller refuses if the key is needed).
   */
  private static yarnEntry(raw: string): { key: string; value?: string; nested: boolean } | undefined {
    if (/^\s*(?:#|$)/.test(raw)) {
      return undefined;
    }
    const token = String.raw`("(?:[^"\\]|\\.)*"|[^\s"#]+)`;
    const match = new RegExp(String.raw`^(\s*)(?:--)?${token}\s+${token}\s*(?:#.*)?$`).exec(raw);
    if (match === null) {
      const key = /^\s*(?:--)?"?([^\s"#:]+)/.exec(raw)?.[1];
      return key === undefined ? undefined : { key, nested: /^\s/.test(raw) };
    }
    const key = match[2] as string;
    const nested = (match[1] as string) !== '';
    // `key: value` is the form of a yarn nested block, not a setting: we do not guess whether it is read.
    return key.endsWith(':')
      ? { key: key.slice(0, -1), nested }
      : { key: RcFile.yarnToken(key), value: RcFile.yarnToken(match[3] as string), nested };
  }

  private static yarnToken(token: string): string {
    if (!token.startsWith('"')) {
      return token;
    }
    try {
      return String(JSON.parse(token));
    } catch {
      return token;
    }
  }
}
