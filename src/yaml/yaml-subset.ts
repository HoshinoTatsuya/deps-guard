import type { YamlCursor } from '../types/yaml-cursor.type';
import type { YamlDocument } from '../types/yaml-document.type';
import type { YamlRawLine } from '../types/yaml-raw-line.type';
import type { YamlSourceLine } from '../types/yaml-source-line.type';
import type { YamlValue } from '../types/yaml-value.type';
import { FlowDepth } from './flow-depth';
import { YamlSubsetError } from './yaml-subset.error';

/**
 * Parsing the YAML subset pnpm writes the lockfile and settings in:
 * block mappings and sequences, flow mappings and lists on one
 * line, quoted strings, block scalars `|`/`>` (with chomping and
 * indentation indicators: that is how the pnpm serialiser writes a multi-line
 * `deprecated`), an explicit key `? …` / `: …` (that is how a key longer than 1024
 * characters is written), comments, several documents separated by `---`.
 *
 * There is one rule: what was read must match what BOTH
 * manager parsers read: js-yaml (pnpm before 11, YAML 1.2 core) and the parser of
 * pnpm 12 (saphyr: reads a scalar by the field type), and everything at least one of them
 * reads differently or ambiguously is refused with {@link YamlSubsetError} with the line
 * number: anchors, tags, the merge key `<<`, a lone CR and other characters
 * that parsers treat as a newline differently, a tab in an indent
 * and as a separator (after `:`, `-`, `?`, inside a flow collection: js-yaml
 * reads it as a space, pnpm 12 refuses or reads it differently), multi-line
 * scalars without a block indicator, a repeated key, a comment inside a
 * flow collection, an unquoted scalar that js-yaml reads as a number in a different
 * form (`1.10` → 1.1, `010` → 10, `-0` → 0) or as a date (`2027-01-13`), a scalar
 * starting with `,` `]` `}`, and a key `True`/`~`/`1.0` that becomes
 * the string `true`/`null`/`1`. A supply gate has no right to read a file
 * "roughly": a line not understood and taken for an empty value is a missed
 * dependency.
 *
 * Unquoted scalars stay strings (except true/false/null), but only
 * those YAML would read as the same string: the canonical integer `1440` is the string
 * `1440`, for js-yaml a number with the same form.
 */
export class YamlSubset {
  private static readonly RESERVED_START = new Set(['&', '*', '!', '|', '>', '%', '@', '`']);

  private static readonly BOM = 0xfeff;

  private static readonly CR = 0x0d;

  private static readonly LF = 0x0a;

  /**
   * Numbers of YAML 1.2 core and js-yaml (with `_`, `0b`/`0o`/`0x`, each with its own
   * digits: `0b08b5…` is a string for js-yaml, it is a yarn checksum, `.inf`, `.nan`).
   */
  private static readonly NUMBER_LIKE =
    /^[-+]?(?:[0-9][0-9_]*(?:\.[0-9_]*)?(?:[eE][-+]?[0-9]+)?|\.[0-9_]+(?:[eE][-+]?[0-9]+)?|\.(?:inf|Inf|INF)|0b[01_]+|0o[0-7_]+|0x[0-9a-fA-F_]+)$|^\.(?:nan|NaN|NAN)$/;

  /** A number YAML will read with the same form: `String(Number(x)) === x` (`-0` is not: it is 0). */
  private static readonly CANONICAL_INTEGER = /^(?:0|-?[1-9][0-9]{0,14})$/;

  /** A YAML 1.1 timestamp that js-yaml reads as a date (pnpm 12 as a string). */
  private static readonly TIMESTAMP =
    /^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:(?:[Tt]|[ \t]+)[0-9]{1,2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]*)?(?:[ \t]*(?:Z|[-+][0-9]{1,2}(?::?[0-9]{2})?))?)?$/;

  /**
   * The scheme for reading unquoted scalars. `core` is like js-yaml by default
   * (pnpm): true/false/null, refusal on numbers in another form, dates and YAML 1.1
   * booleans. `failsafe` is like yarn 2+ (js-yaml with the FAILSAFE schema): every
   * non-empty scalar is a string as written, an empty value is null.
   */
  private static schema: 'core' | 'failsafe' = 'core';

  /** All documents, scalars by the FAILSAFE schema (that is how yarn 2+ reads yarn.lock and .yarnrc.yml). */
  public static parseFailsafe(source: string): YamlDocument {
    const previous = YamlSubset.schema;
    YamlSubset.schema = 'failsafe';
    try {
      return YamlSubset.parse(source);
    } finally {
      YamlSubset.schema = previous;
    }
  }

  public static parseAll(source: string): YamlDocument[] {
    const text = source.charCodeAt(0) === YamlSubset.BOM ? source.slice(1) : source;
    YamlSubset.rejectCharacters(text);
    const documents: YamlRawLine[][] = [[]];
    const raws = text.split(/\r\n|\n/);
    // A newline at the end of the file ends the last line rather than opening a new empty one.
    if (raws.length > 1 && raws[raws.length - 1] === '') {
      raws.pop();
    }
    raws.forEach((raw, index) => {
      const no = index + 1;
      if (raw === '---') {
        documents.push([]);
        return;
      }
      // js-yaml reads `---x` as a document marker and the key `x`, a YAML 1.2 parser as the key `---x`.
      if (/^(?:\.\.\.|%|---)/.test(raw)) {
        throw new YamlSubsetError(no, 'directives and document markers other than "---" are not supported');
      }
      documents[documents.length - 1]?.push({ raw, no });
    });
    return documents
      .filter(
        (lines, index) =>
          lines.some((line) => YamlSubset.isSignificant(line.raw)) || (index === 0 && documents.length === 1),
      )
      .map((lines) => YamlSubset.parseDocument(lines));
  }

  /** Exactly one document; several or none are refused. */
  public static parse(source: string): YamlDocument {
    const documents = YamlSubset.parseAll(source);
    if (documents.length !== 1) {
      throw new YamlSubsetError(1, `expected one document, found ${documents.length}`);
    }
    return documents[0] as YamlDocument;
  }

  private static rejectCharacters(text: string): void {
    for (let at = 0; at < text.length; at += 1) {
      const code = text.charCodeAt(at);
      if (!YamlSubset.isForbidden(code, text.charCodeAt(at + 1))) {
        continue;
      }
      throw new YamlSubsetError(
        text.slice(0, at).split('\n').length,
        code === YamlSubset.CR
          ? 'a lone CR: YAML parsers read it as a newline, and this file is not written that way'
          : `character U+${code.toString(16).toUpperCase().padStart(4, '0')} outside the subset: YAML parsers read it differently`,
      );
    }
  }

  /**
   * Characters YAML parsers read differently or as a
   * newline: C0 controls (except tab, LF and CR before LF), DEL, C1 (including
   * NEL), Unicode line and paragraph separators, a BOM not at the start.
   */
  private static isForbidden(code: number, next: number): boolean {
    if (code === YamlSubset.CR) {
      return next !== YamlSubset.LF;
    }
    return (
      (code < 0x20 && code !== 0x09 && code !== YamlSubset.LF) ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === YamlSubset.BOM
    );
  }

  private static isSignificant(raw: string): boolean {
    return !/^[ \t]*(?:#.*)?$/.test(raw);
  }

  private static parseDocument(lines: readonly YamlRawLine[]): YamlDocument {
    const cursor: YamlCursor = { lines, index: 0, keyLines: new WeakMap() };
    const first = YamlSubset.peek(cursor);
    let value: YamlValue = null;
    if (first) {
      if (first.indent !== 0) {
        throw new YamlSubsetError(first.no, 'the document starts with an indent');
      }
      if (YamlSubset.isBlockNode(first.text, first.no)) {
        value = YamlSubset.parseBlock(cursor, 0);
      } else if (YamlSubset.isFlowStart(first.text)) {
        // The whole document is a flow collection (JSON form): the closing bracket may be at any indent.
        cursor.index += 1;
        value = YamlSubset.parseFlowLines(cursor, first.text, first.no, -1);
      } else {
        value = YamlSubset.parseInline(first.text, first.no);
        cursor.index += 1;
      }
      const rest = YamlSubset.peek(cursor);
      if (rest) {
        throw new YamlSubsetError(rest.no, 'extra content after the root value');
      }
    }
    const keyLines = cursor.keyLines;
    return {
      value,
      lineOf: (owner, key) => keyLines.get(owner)?.get(key),
    };
  }

  /** The next significant line (empty lines and comments are skipped). */
  private static peek(cursor: YamlCursor): YamlSourceLine | undefined {
    for (; cursor.index < cursor.lines.length; cursor.index += 1) {
      if (cursor.replaced?.index === cursor.index) {
        return cursor.replaced.line;
      }
      const { raw, no } = cursor.lines[cursor.index] as YamlRawLine;
      const leading = (/^[ \t]*/.exec(raw) as RegExpExecArray)[0];
      const rest = raw.slice(leading.length);
      if (rest === '' || rest.startsWith('#')) {
        continue;
      }
      if (leading.includes('\t')) {
        throw new YamlSubsetError(no, 'a tab in the indent');
      }
      return { indent: leading.length, text: rest.replace(/[ \t]+$/, ''), no };
    }
    return undefined;
  }

  private static isBlockNode(text: string, no: number): boolean {
    return (
      YamlSubset.isSequenceItem(text) ||
      YamlSubset.isExplicitKey(text) ||
      YamlSubset.splitKey(text, no) !== undefined
    );
  }

  private static isSequenceItem(text: string): boolean {
    return /^-(?:[ \t]|$)/.test(text);
  }

  private static isExplicitKey(text: string): boolean {
    return /^\?(?:[ \t]|$)/.test(text);
  }

  /**
   * The text after the indicator (`:`, `-`, `?`) at position `at` without separator spaces.
   * A tab in the separator is refused: js-yaml reads it as a space, pnpm 12
   * refuses ("tabs disallowed", "':' must be followed by a valid YAML
   * whitespace"): the parsers have no shared reading, and the gate does not guess
   * (`? \t"key"` the gate would otherwise read as a key with quotes).
   */
  private static afterIndicator(text: string, at: number, no: number): string {
    const rest = text.slice(at);
    const run = (/^[ \t]*/.exec(rest) as RegExpExecArray)[0];
    if (run.includes('\t')) {
      throw new YamlSubsetError(
        no,
        `a tab after "${text.slice(at - 1, at)}": the js-yaml and pnpm 12 parsers read it differently; replace it with a space`,
      );
    }
    return rest.slice(run.length);
  }

  private static parseBlock(cursor: YamlCursor, indent: number): YamlValue {
    const line = YamlSubset.peek(cursor) as YamlSourceLine;
    return YamlSubset.isSequenceItem(line.text)
      ? YamlSubset.parseSequence(cursor, indent)
      : YamlSubset.parseMapping(cursor, indent);
  }

  private static parseMapping(cursor: YamlCursor, indent: number): YamlValue {
    const result: { [key: string]: YamlValue } = Object.create(null);
    const keyLines = new Map<string, number>();
    cursor.keyLines.set(result, keyLines);
    for (let line = YamlSubset.peek(cursor); line && line.indent === indent; line = YamlSubset.peek(cursor)) {
      if (YamlSubset.isSequenceItem(line.text)) {
        throw new YamlSubsetError(line.no, 'a sequence item among mapping keys');
      }
      const explicit = YamlSubset.isExplicitKey(line.text);
      const entry = explicit ? YamlSubset.explicitKey(line) : YamlSubset.splitKey(line.text, line.no);
      if (!entry) {
        throw new YamlSubsetError(line.no, 'expected a mapping key "key: value"');
      }
      if (keyLines.has(entry.key)) {
        throw new YamlSubsetError(
          line.no,
          `key "${entry.key}" repeated (the first one is on line ${keyLines.get(entry.key)})`,
        );
      }
      keyLines.set(entry.key, line.no);
      cursor.index += 1;
      result[entry.key] = explicit
        ? YamlSubset.parseExplicitValue(cursor, indent, line.no)
        : YamlSubset.parseEntryValue(cursor, indent, entry.rest, line.no);
    }
    return result;
  }

  /** `? key`: a key on one line (a scalar); the value is on the next line `: …`. */
  private static explicitKey(line: YamlSourceLine): { key: string; rest: string } {
    const content = YamlSubset.afterIndicator(line.text, 1, line.no);
    if (content === '' || content.startsWith('{') || content.startsWith('[')) {
      throw new YamlSubsetError(line.no, 'an explicit key "?" may only be a one-line scalar');
    }
    if (content.startsWith("'") || content.startsWith('"')) {
      const quoted = YamlSubset.readQuoted(content, 0, line.no);
      YamlSubset.expectEnd(content, quoted.end, line.no);
      return { key: YamlSubset.checkKey(quoted.value, true, line.no), rest: '' };
    }
    const value = YamlSubset.parseInline(content, line.no);
    if (typeof value !== 'string') {
      throw new YamlSubsetError(line.no, `explicit key "${content}" is not a string`);
    }
    return { key: YamlSubset.checkKey(value, false, line.no), rest: '' };
  }

  private static parseExplicitValue(cursor: YamlCursor, indent: number, keyNo: number): YamlValue {
    const line = YamlSubset.peek(cursor);
    if (!line || line.indent !== indent || !/^:(?:[ \t]|$)/.test(line.text)) {
      throw new YamlSubsetError(
        keyNo,
        'after an explicit key "?" a line ": value" with the same indent was expected',
      );
    }
    const rest = YamlSubset.afterIndicator(line.text, 1, line.no);
    if (
      rest !== '' &&
      !rest.startsWith('{') &&
      !rest.startsWith('[') &&
      (YamlSubset.isSequenceItem(rest) || YamlSubset.splitKey(rest, line.no) !== undefined)
    ) {
      const nested = indent + (line.text.length - rest.length);
      cursor.replaced = { index: cursor.index, line: { indent: nested, text: rest, no: line.no } };
      return YamlSubset.parseBlock(cursor, nested);
    }
    cursor.index += 1;
    return YamlSubset.parseEntryValue(cursor, indent, rest, line.no);
  }

  private static parseEntryValue(cursor: YamlCursor, indent: number, rest: string, no: number): YamlValue {
    if (rest !== '') {
      if (rest.startsWith('|') || rest.startsWith('>')) {
        return YamlSubset.parseBlockScalar(cursor, indent, rest, no);
      }
      const value = YamlSubset.isFlowStart(rest)
        ? YamlSubset.parseFlowLines(cursor, rest, no, indent)
        : YamlSubset.parseInline(rest, no);
      YamlSubset.expectNoDeeper(cursor, indent);
      return value;
    }
    const next = YamlSubset.peek(cursor);
    if (next && next.indent > indent && YamlSubset.isFlowStart(next.text)) {
      cursor.index += 1;
      const value = YamlSubset.parseFlowLines(cursor, next.text, next.no, indent);
      YamlSubset.expectNoDeeper(cursor, indent);
      return value;
    }
    if (next && next.indent > indent) {
      return YamlSubset.parseBlock(cursor, next.indent);
    }
    if (next && next.indent === indent && YamlSubset.isSequenceItem(next.text)) {
      return YamlSubset.parseSequence(cursor, indent);
    }
    return null;
  }

  /**
   * A block scalar `|`/`>` with a chomping indicator (`-`, `+`) and an indentation indicator
   * (`1`–`9`), by the rules of YAML 1.2 (8.1): the content indent is that of the first
   * non-empty line or the parent one + the indicator; for `>` a single newline
   * between text lines is a space, for lines with a larger indent and
   * empty lines it is kept.
   */
  private static parseBlockScalar(cursor: YamlCursor, parent: number, header: string, no: number): string {
    const match = /^([|>])(?:([1-9])([-+])?|([-+])([1-9])?)?(?: +#.*)?$/.exec(header);
    if (!match) {
      throw new YamlSubsetError(no, `block scalar header "${header}" not parsed`);
    }
    const folded = match[1] === '>';
    const indicator = match[2] ?? match[5];
    const chomping = match[3] ?? match[4] ?? '';
    let content = indicator === undefined ? undefined : parent + Number(indicator);
    let result = '';
    let empty = 0;
    let leadingSpaces = 0;
    let didRead = false;
    let moreIndented = false;
    for (; cursor.index < cursor.lines.length; cursor.index += 1) {
      const { raw, no: lineNo } = cursor.lines[cursor.index] as YamlRawLine;
      const spaces = (/^ */.exec(raw) as RegExpExecArray)[0].length;
      const blank = spaces === raw.length;
      if (content === undefined) {
        if (blank) {
          leadingSpaces = Math.max(leadingSpaces, spaces);
          empty += 1;
          continue;
        }
        if (spaces <= parent) {
          break;
        }
        if (leadingSpaces > spaces) {
          throw new YamlSubsetError(
            lineNo,
            'an empty line of a block scalar with an indent larger than the content one',
          );
        }
        content = spaces;
      }
      if (blank && spaces <= content) {
        empty += 1;
        continue;
      }
      if (spaces < content) {
        break;
      }
      const text = raw.slice(content);
      if (!folded) {
        result += '\n'.repeat(didRead ? 1 + empty : empty);
      } else if (text.startsWith(' ') || text.startsWith('\t')) {
        moreIndented = true;
        result += '\n'.repeat(didRead ? 1 + empty : empty);
      } else if (moreIndented) {
        moreIndented = false;
        result += '\n'.repeat(empty + 1);
      } else if (empty === 0) {
        result += didRead ? ' ' : '';
      } else {
        result += '\n'.repeat(empty);
      }
      result += text;
      didRead = true;
      empty = 0;
    }
    if (chomping === '+') {
      result += '\n'.repeat(didRead ? 1 + empty : empty);
    } else if (chomping === '' && didRead) {
      result += '\n';
    }
    return result;
  }

  private static parseSequence(cursor: YamlCursor, indent: number): YamlValue {
    const result: YamlValue[] = [];
    for (let line = YamlSubset.peek(cursor); line && line.indent === indent; line = YamlSubset.peek(cursor)) {
      if (!YamlSubset.isSequenceItem(line.text)) {
        break;
      }
      const content = YamlSubset.afterIndicator(line.text, 1, line.no);
      if (content === '') {
        cursor.index += 1;
        const next = YamlSubset.peek(cursor);
        if (next && next.indent > indent && YamlSubset.isFlowStart(next.text)) {
          cursor.index += 1;
          result.push(YamlSubset.parseFlowLines(cursor, next.text, next.no, indent));
          YamlSubset.expectNoDeeper(cursor, indent);
          continue;
        }
        result.push(next && next.indent > indent ? YamlSubset.parseBlock(cursor, next.indent) : null);
        continue;
      }
      if (YamlSubset.isFlowStart(content)) {
        cursor.index += 1;
        result.push(YamlSubset.parseFlowLines(cursor, content, line.no, indent));
        YamlSubset.expectNoDeeper(cursor, indent);
        continue;
      }
      if (content.startsWith('|') || content.startsWith('>') || YamlSubset.isExplicitKey(content)) {
        throw new YamlSubsetError(
          line.no,
          'a block scalar or an explicit key in a sequence item is not supported',
        );
      }
      if (!content.startsWith('{') && !content.startsWith('[') && YamlSubset.splitKey(content, line.no)) {
        const nested = indent + (line.text.length - content.length);
        cursor.replaced = { index: cursor.index, line: { indent: nested, text: content, no: line.no } };
        result.push(YamlSubset.parseMapping(cursor, nested));
        continue;
      }
      cursor.index += 1;
      result.push(YamlSubset.parseInline(content, line.no));
      const next = YamlSubset.peek(cursor);
      if (next && next.indent > indent) {
        throw new YamlSubsetError(next.no, 'a multi-line scalar or an extra indent is not supported');
      }
    }
    return result;
  }

  private static isFlowStart(text: string): boolean {
    return text.startsWith('{') || text.startsWith('[');
  }

  private static expectNoDeeper(cursor: YamlCursor, indent: number): void {
    const next = YamlSubset.peek(cursor);
    if (next && next.indent > indent) {
      throw new YamlSubsetError(next.no, 'a multi-line scalar or an extra indent is not supported');
    }
  }

  /**
   * A flow collection started by line `start` and, if not closed on it,
   * continued on the following lines (that is how prettier writes it: `{` and `}` on
   * their own lines). Continuation lines are joined with a space: that is how YAML
   * folds a newline inside a flow context. The depth is counted as the lines
   * are read ({@link FlowDepth}): each line is scanned once. An empty
   * line, a comment, a quoted string across a newline and a content line
   * with an indent no deeper than the parent are refused (pnpm 12 does not read such
   * a line); at the parent indent only the closing bracket is allowed:
   * both parsers read it.
   */
  private static parseFlowLines(cursor: YamlCursor, start: string, no: number, parent: number): YamlValue {
    let text = start;
    const depth = new FlowDepth();
    let open = depth.feed(start, no);
    while (open > 0) {
      const line = cursor.lines[cursor.index];
      if (line === undefined) {
        throw new YamlSubsetError(no, 'the flow collection is not closed before the end of the document');
      }
      const leading = (/^[ \t]*/.exec(line.raw) as RegExpExecArray)[0];
      const body = line.raw.slice(leading.length).replace(/[ \t]+$/, '');
      if (body === '' || body.startsWith('#')) {
        throw new YamlSubsetError(line.no, 'an empty line or a comment inside a multi-line flow collection');
      }
      if (leading.includes('\t')) {
        throw new YamlSubsetError(line.no, 'a flow collection line with a tab in the indent');
      }
      const closer = leading.length <= parent;
      if (closer && !/^[\]}]/.test(body)) {
        throw new YamlSubsetError(line.no, 'a flow collection line without an indent from the parent');
      }
      text += ` ${body}`;
      cursor.index += 1;
      open = depth.feed(` ${body}`, line.no);
      if (closer && open > 0) {
        throw new YamlSubsetError(
          line.no,
          'a bracket at the parent indent does not close the flow collection',
        );
      }
    }
    const parsed = YamlSubset.readFlow(text, 0, no);
    YamlSubset.expectEnd(text, parsed.end, no);
    return parsed.value;
  }

  /** `key: rest`, or `undefined` if the line is not a mapping entry. */
  /**
   * `key: rest`, or `undefined` if the line is not a mapping entry.
   * The key ends at the first `:` followed by a space, a tab or the end of the
   * line (that is how both parsers read it); the separator is {@link afterIndicator}.
   */
  private static splitKey(text: string, no: number): { key: string; rest: string } | undefined {
    if (text.startsWith("'") || text.startsWith('"')) {
      const quoted = YamlSubset.readQuoted(text, 0, no);
      const after = text.slice(quoted.end);
      if (/^:(?:[ \t]|$)/.test(after)) {
        return {
          key: YamlSubset.checkKey(quoted.value, true, no),
          rest: YamlSubset.restOf(YamlSubset.afterIndicator(text, quoted.end + 1, no)),
        };
      }
      return undefined;
    }
    const match = /^(.*?):(?=[ \t]|$)/.exec(text);
    if (!match || match[1] === undefined) {
      return undefined;
    }
    const key = YamlSubset.trimSpaces(match[1]);
    if (key === '' || /^[{[\]},#&*!|>%@`'"]/.test(key) || /^[-?:](?:[ \t]|$)/.test(key)) {
      return undefined;
    }
    if (/[ \t]#/.test(key)) {
      throw new YamlSubsetError(no, `key "${key}" outside the supported subset`);
    }
    return {
      key: YamlSubset.checkKey(key, false, no),
      rest: YamlSubset.restOf(YamlSubset.afterIndicator(text, match[0].length, no)),
    };
  }

  private static restOf(text: string): string {
    const rest = YamlSubset.trimSpaces(text);
    return rest.startsWith('#') ? '' : rest;
  }

  /**
   * A key the manager will read as the same string. `<<` is the merge key
   * (js-yaml merges someone else's fields into the mapping, a YAML 1.2 parser does not);
   * js-yaml turns the unquoted keys `True`, `~`, `1.0` into `true`, `null`, `1`.
   */
  private static checkKey(key: string, quoted: boolean, no: number): string {
    if (key === '<<') {
      throw new YamlSubsetError(no, 'the merge key "<<" is not supported: it is read differently');
    }
    if (!quoted) {
      const resolved = YamlSubset.resolvePlain(key, no, false);
      if (typeof resolved !== 'string' && String(resolved) !== key) {
        throw new YamlSubsetError(no, `the unquoted key "${key}" is read as ${String(resolved)}`);
      }
    }
    return key;
  }

  private static parseInline(text: string, no: number): YamlValue {
    const first = text[0] ?? '';
    if (first === '{' || first === '[') {
      const parsed = YamlSubset.readFlow(text, 0, no);
      YamlSubset.expectEnd(text, parsed.end, no);
      return parsed.value;
    }
    if (first === "'" || first === '"') {
      const quoted = YamlSubset.readQuoted(text, 0, no);
      YamlSubset.expectEnd(text, quoted.end, no);
      return quoted.value;
    }
    if (YamlSubset.RESERVED_START.has(first) || first === '#' || /^[,\]}]/.test(first)) {
      throw new YamlSubsetError(
        no,
        `a value starting with "${first}" is not supported (an anchor, a tag, a block scalar, a bracket)`,
      );
    }
    if (/^[-?:](?:[ \t]|$)/.test(text)) {
      throw new YamlSubsetError(no, `the value starts with the indicator "${first}"`);
    }
    const commentAt = text.search(/[ \t]#/);
    const plain = YamlSubset.trimSpaces(commentAt >= 0 ? text.slice(0, commentAt) : text);
    if (/:(?:[ \t]|$)/.test(plain)) {
      throw new YamlSubsetError(no, `an unquoted scalar contains ": ", ambiguous: ${plain}`);
    }
    return YamlSubset.resolvePlain(plain, no);
  }

  private static expectEnd(text: string, end: number, no: number): void {
    const rest = text.slice(end);
    if (YamlSubset.trimSpaces(rest) !== '' && !/^[ \t]+#/.test(rest)) {
      throw new YamlSubsetError(no, `extra text after the value: ${YamlSubset.trimSpaces(rest)}`);
    }
  }

  /**
   * An unquoted scalar. The value `True`/`FALSE` and YAML 1.1 booleans (`yes`, `no`,
   * `on`, `off`, `y`, `n` in any case) are refused: pnpm 12 reads them by the field
   * type (in a string field as the string `True`, in a boolean field `yes` as true), js-yaml
   * the other way round; there is no shared reading. `true`/`false` are booleans for both, and a field
   * that expects a string checks the type itself.
   */
  private static resolvePlain(plain: string, no: number, asValue = true): YamlValue {
    if (YamlSubset.schema === 'failsafe') {
      return plain === '' ? null : plain;
    }
    if (
      asValue &&
      /^(?:True|TRUE|False|FALSE|y|Y|yes|Yes|YES|n|N|no|No|NO|on|On|ON|off|Off|OFF)$/.test(plain)
    ) {
      throw new YamlSubsetError(
        no,
        `unquoted "${plain}" is read differently by pnpm 12 and js-yaml (a boolean or a string); write true/false or use quotes`,
      );
    }
    if (/^(?:true|True|TRUE)$/.test(plain)) {
      return true;
    }
    if (/^(?:false|False|FALSE)$/.test(plain)) {
      return false;
    }
    if (/^(?:null|Null|NULL|~)?$/.test(plain)) {
      return null;
    }
    if (YamlSubset.NUMBER_LIKE.test(plain) && !YamlSubset.CANONICAL_INTEGER.test(plain)) {
      throw new YamlSubsetError(
        no,
        `YAML reads the unquoted "${plain}" as a number with a different form; put it in quotes`,
      );
    }
    if (YamlSubset.TIMESTAMP.test(plain)) {
      throw new YamlSubsetError(
        no,
        `js-yaml reads the unquoted "${plain}" as a date, pnpm 12 as a string: put it in quotes`,
      );
    }
    return plain;
  }

  /** Spaces and tabs at the edges: only they are separators in YAML (not NBSP and other `\s`). */
  private static trimSpaces(text: string): string {
    return text.replace(/^[ \t]+|[ \t]+$/g, '');
  }

  private static readQuoted(text: string, start: number, no: number): { value: string; end: number } {
    const quote = text[start];
    let value = '';
    let index = start + 1;
    while (index < text.length) {
      const char = text[index] as string;
      if (quote === "'") {
        if (char === "'") {
          if (text[index + 1] === "'") {
            value += "'";
            index += 2;
            continue;
          }
          return { value, end: index + 1 };
        }
        value += char;
        index += 1;
        continue;
      }
      if (char === '"') {
        return { value, end: index + 1 };
      }
      if (char === '\\') {
        const escaped = YamlSubset.readEscape(text, index, no);
        value += escaped.value;
        index = escaped.end;
        continue;
      }
      value += char;
      index += 1;
    }
    throw new YamlSubsetError(no, 'the quoted string is not closed on the same line');
  }

  private static readEscape(text: string, at: number, no: number): { value: string; end: number } {
    const code = text[at + 1] ?? '';
    const simple: Record<string, string> = {
      '\\': '\\',
      '"': '"',
      '/': '/',
      n: '\n',
      t: '\t',
      r: '\r',
      '0': '\0',
      ' ': ' ',
    };
    const mapped = Object.hasOwn(simple, code) ? simple[code] : undefined;
    if (mapped !== undefined) {
      return { value: mapped, end: at + 2 };
    }
    const width = code === 'x' ? 2 : code === 'u' ? 4 : code === 'U' ? 8 : 0;
    const hex = text.slice(at + 2, at + 2 + width);
    if (width === 0 || !new RegExp(`^[0-9a-fA-F]{${width}}$`).test(hex)) {
      throw new YamlSubsetError(no, `unknown escape sequence \\${code}`);
    }
    const point = Number.parseInt(hex, 16);
    if (point > 0x10ffff) {
      throw new YamlSubsetError(no, `escape sequence \\${code}${hex} is outside Unicode`);
    }
    return { value: String.fromCodePoint(point), end: at + 2 + width };
  }

  private static readFlow(text: string, start: number, no: number): { value: YamlValue; end: number } {
    const open = text[start];
    const close = open === '{' ? '}' : ']';
    const mapping: { [key: string]: YamlValue } = Object.create(null);
    const sequence: YamlValue[] = [];
    let index = YamlSubset.skipSpaces(text, start + 1, no);
    if (text[index] === close) {
      return { value: open === '{' ? mapping : sequence, end: index + 1 };
    }
    for (;;) {
      if (open === '{') {
        const key = YamlSubset.readFlowScalar(text, index, no, true);
        index = YamlSubset.skipSpaces(text, key.end, no);
        if (text[index] !== ':') {
          throw new YamlSubsetError(no, 'expected ":" in the flow mapping');
        }
        if (typeof key.value !== 'string' || key.empty) {
          throw new YamlSubsetError(no, 'a flow mapping key is not a string');
        }
        const name = YamlSubset.checkKey(key.value, key.quoted, no);
        if (name in mapping) {
          throw new YamlSubsetError(no, `key "${name}" repeated`);
        }
        index = YamlSubset.skipSpaces(text, index + 1, no);
        const item = YamlSubset.readFlowValue(text, index, no);
        mapping[name] = item.value;
        index = YamlSubset.skipSpaces(text, item.end, no);
      } else {
        const item = YamlSubset.readFlowValue(text, index, no);
        if (item.empty) {
          throw new YamlSubsetError(no, 'an empty flow list item');
        }
        sequence.push(item.value);
        index = YamlSubset.skipSpaces(text, item.end, no);
      }
      if (text[index] === ',') {
        index = YamlSubset.skipSpaces(text, index + 1, no);
        // A comma before the closing bracket is allowed in YAML and adds nothing.
        if (text[index] === close) {
          return { value: open === '{' ? mapping : sequence, end: index + 1 };
        }
        continue;
      }
      if (text[index] === close) {
        return { value: open === '{' ? mapping : sequence, end: index + 1 };
      }
      throw new YamlSubsetError(no, `the flow collection is not closed with "${close}" on the same line`);
    }
  }

  private static readFlowValue(
    text: string,
    start: number,
    no: number,
  ): { value: YamlValue; end: number; empty: boolean } {
    const first = text[start];
    if (first === '{' || first === '[') {
      return { ...YamlSubset.readFlow(text, start, no), empty: false };
    }
    const scalar = YamlSubset.readFlowScalar(text, start, no, false);
    return { value: scalar.value, end: scalar.end, empty: scalar.empty };
  }

  private static readFlowScalar(
    text: string,
    start: number,
    no: number,
    asKey: boolean,
  ): { value: YamlValue; end: number; quoted: boolean; empty: boolean } {
    const first = text[start] ?? '';
    if (first === "'" || first === '"') {
      return { ...YamlSubset.readQuoted(text, start, no), quoted: true, empty: false };
    }
    if (
      YamlSubset.RESERVED_START.has(first) ||
      first === '#' ||
      /^[-?:](?:[ \t,\]}]|$)/.test(text.slice(start))
    ) {
      throw new YamlSubsetError(no, `a value starting with "${first}" is not supported`);
    }
    let index = start;
    while (index < text.length) {
      const char = text[index] as string;
      if (char === ',' || char === '}' || char === ']' || char === '{' || char === '[') {
        break;
      }
      if (char === ':' && /[ \t,}\]]/.test(text[index + 1] ?? ' ')) {
        break;
      }
      if (char === '#' && (text[index - 1] === ' ' || text[index - 1] === '\t')) {
        throw new YamlSubsetError(no, 'a comment inside a flow collection is not supported');
      }
      index += 1;
    }
    const raw = text.slice(start, index);
    if (raw.includes('\t')) {
      throw new YamlSubsetError(no, 'a tab inside a flow collection: parsers read it differently');
    }
    const plain = YamlSubset.trimSpaces(raw);
    return {
      value: asKey ? plain : YamlSubset.resolvePlain(plain, no),
      end: index,
      quoted: false,
      empty: plain === '',
    };
  }

  /** Spaces between flow collection items; a tab there is refused (pnpm 12 does not accept it). */
  private static skipSpaces(text: string, index: number, no: number): number {
    let at = index;
    while (text[at] === ' ' || text[at] === '\t') {
      if (text[at] === '\t') {
        throw new YamlSubsetError(no, 'a tab inside a flow collection: parsers read it differently');
      }
      at += 1;
    }
    return at;
  }
}
