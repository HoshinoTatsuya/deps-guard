import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { dump, FAILSAFE_SCHEMA, loadAll } from 'js-yaml';
import { parseAllDocuments } from 'yaml';

import { TempDir } from '../testing/temp-dir';
import { FlowDepth } from './flow-depth';
import { YamlSubset } from './yaml-subset';
import { YamlSubsetError } from './yaml-subset.error';

/** Numbers of the reference parsers are strings: the subset does not turn versions into numbers. */
const normalize = (value: unknown): unknown => {
  if (typeof value === 'number') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map(normalize);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, normalize(inner)]));
  }
  return value;
};

const reference = (text: string): unknown[] =>
  parseAllDocuments(text)
    .map((document) => normalize(document.toJS()))
    .filter((value) => value !== null);

/** How the package manager reads the lockfile and settings (js-yaml, the default schema: with the `<<` merge). */
const manager = (text: string): unknown[] =>
  loadAll(text)
    .map(normalize)
    .filter((value) => value !== null && value !== undefined);

const mine = (text: string): unknown[] =>
  YamlSubset.parseAll(text).map((document) => normalize(document.value));

/** How pnpm writes the lockfile. */
const pnpmDump = (value: unknown): string =>
  dump(value, { lineWidth: 1000, noCompatMode: true, noRefs: true, sortKeys: false });

const char = (code: number): string => String.fromCharCode(code);

describe('YamlSubset', () => {
  it('block mappings, sequences, flow, quotes, comments, several documents', () => {
    const text = [
      '---',
      "lockfileVersion: '9.0'",
      '# comment',
      'settings:',
      '  autoInstallPeers: true   # tail',
      'packages:',
      "  - '.'",
      '  - name: a',
      "    version: '1.10'",
      "'@scope/x@1.0.0':",
      "  resolution: {integrity: sha512-abc==, tarball: 'http://h/x.tgz'}",
      '  cpu: [arm64, x64]',
      '  empty: {}',
      '  quoted: "a\\tb \\u00e9"',
      "  single: 'it''s'",
      '  nothing:',
      '---',
      'second: doc',
      '',
    ].join('\n');
    expect(mine(text)).toEqual(reference(text));
    expect(mine(text)).toEqual(manager(text));
    const first = YamlSubset.parseAll(text)[0]?.value as Record<string, Record<string, unknown>>;
    expect(first['@scope/x@1.0.0']?.quoted).toBe(`a\tb ${char(0xe9)}`);
    expect((first.packages as unknown as Array<Record<string, string>>)[1]?.version).toBe('1.10');
  });

  it('the key line number', () => {
    const document = YamlSubset.parse('a:\n  b: 1\n  c: 2\n');
    const a = (document.value as Record<string, object>).a as object;
    expect(document.lineOf(a, 'c')).toBe(3);
    expect(document.lineOf(a, 'zzz')).toBeUndefined();
  });

  it('pnpm serialiser forms: a key longer than 1024 characters ("? … / : …") and a multi-line deprecated ("|-", "|2-", "|+", ">-")', () => {
    const peers = Array.from(
      { length: 40 },
      (_, index) => `(@scope/peer-package-number-${index}@11.1.29)`,
    ).join('');
    const lock = {
      lockfileVersion: '9.0',
      importers: { '.': { dependencies: { a: { specifier: '1.0.0', version: '1.0.0' } } } },
      packages: {
        'a@1.0.0': {
          resolution: { integrity: 'sha512-AAAA' },
          deprecated: 'Deprecated due to a bug, see\n  https://example.com/issue.\n\n# not a comment',
        },
        'b@1.0.0': {
          resolution: { integrity: 'sha512-BBBB' },
          deprecated: '  with a space at the start\nand further',
        },
        'c@1.0.0': { resolution: { integrity: 'sha512-CCCC' }, deprecated: 'tail\n\n' },
        'd@1.0.0': { resolution: { integrity: 'sha512-DDDD' }, deprecated: `${'x'.repeat(1100)} end` },
      },
      snapshots: {
        [`a@1.0.0${peers}`]: { dependencies: { b: '1.0.0' } },
        [`b@1.0.0${peers}`]: {},
        [`c@1.0.0${peers}`]: { optional: true },
      },
    };
    const text = pnpmDump(lock);
    // Without these forms the check would be about something else: the serialiser must produce them.
    expect(text).toMatch(/^ {2}\? a@1\.0\.0\(/m);
    expect(text).toMatch(/^ {2}: dependencies:$/m);
    expect(text).toContain('deprecated: |-\n');
    expect(text).toContain('deprecated: |2-\n');
    expect(text).toContain('deprecated: |+\n');
    expect(text).toContain('deprecated: >-\n');
    expect(mine(text)).toEqual(manager(text));
    expect(mine(text)).toEqual([normalize(lock)]);
    const document = YamlSubset.parse(text);
    const snapshots = (document.value as Record<string, object>).snapshots as object;
    expect(text.split('\n')[(document.lineOf(snapshots, `a@1.0.0${peers}`) as number) - 1]).toMatch(
      /^ {2}\? /,
    );
  });

  it.each([
    [
      'a lockfile after prettier: "{" and "}" on their own lines',
      "packages:\n  '@b/g@7.28.3':\n    resolution:\n      {\n        integrity: sha512-x==,\n      }\n    engines: { node: '>=6.9.0' }\n",
    ],
    ['started on the key line', 'a: {\n    x: 1,\n    y: [1,\n     2]\n  }\nb: 2\n'],
    ['in a sequence item', 'l:\n  - {\n    a: 1 }\n  - [x,\n    w]\n  -\n    {\n      z: 1 }\n'],
    ['an unquoted scalar across a newline', 'a: { b: c\n  d }\n'],
  ])('a multi-line flow collection (%s) reads as in js-yaml', (_name, text) => {
    expect(mine(text)).toEqual(manager(text));
    expect(mine(text)).toEqual(reference(text));
  });

  it.each([
    ['an empty line inside', 'a: {\n\n b: 1 }\n'],
    ['a comment inside', 'a: {\n# c\n b: 1 }\n'],
    ['a quoted string across a newline', "a: { b: 'x\n  y' }\n"],
    ['content without an indent from the parent', 'a: {\n  x: 1,\ny: 2\n  }\n'],
    ['not closed before the end of the document', 'a: {\n  x: 1\n'],
  ])('a multi-line flow collection: %s is refused', (_name, text) => {
    expect(() => YamlSubset.parseAll(text)).toThrow(YamlSubsetError);
  });

  it.each([
    ['literal', 'a: |\n  x\n   y\n\n  z\nb: 1\n'],
    ['literal strip', 'a: |-\n  x\n\n\nb: 1\n'],
    ['literal keep', 'a: |+\n  x\n\n\nb: 1\n'],
    ['keep at the end of the file', 'a: |+\n  x\n\n'],
    ['without a newline at the end', 'a: |\n  x'],
    ['an indentation indicator', 'a: |2\n   x\n  y\n'],
    ['an indentation indicator in a nested one', 'a:\n  b: |1-\n    x\n   y\n'],
    ['leading empty lines', 'a: |\n\n\n  x\n'],
    ['a comment in the header', 'a: |- # note\n  x\n'],
    ['"#" inside is text', 'a: |\n  # x\n  y\nb: 1\n'],
    ['a tab after the indent', 'a: |\n  \tx\n'],
    ['empty', 'a: |\nb: 1\n'],
    ['empty keep', 'a: |+\n\n\nb: 1\n'],
    ['folded', 'a: >\n  x\n  y\n\n  z\n   w\n  v\n'],
    ['folded strip', 'a: >-\n  x\n  y\n'],
    ['folded with a leading empty line', 'a: >\n\n  x\n  y\n'],
    ['folded with a more indented line', 'a: >\n  x\n   y\n  z\n\n   w\n'],
    ['in a compact sequence mapping', 'l:\n  - a: |\n      x\n    b: 1\n'],
  ])('a block scalar (%s) reads as in js-yaml and YAML 1.2', (_name, text) => {
    expect(mine(text)).toEqual(manager(text));
    expect(mine(text)).toEqual(reference(text));
  });

  it.each([
    ['an anchor', 'a: &x 1\n'],
    ['an alias', 'a: *x\n'],
    ['a tag', 'a: !!str 1\n'],
    ['a multi-line scalar', 'a: one\n  two\n'],
    ['a repeated key', 'a: 1\na: 2\n'],
    ['a repeated key quoted and unquoted', "'a': 1\na: 2\n"],
    ['a repeated key through an escape', '"a": 1\n"\\x61": 2\n'],
    ['a tab in the indent', 'a:\n\tb: 1\n'],
    ['an unclosed quote', "a: 'x\n"],
    ['an unclosed flow collection', 'a: {b: 1\nc: 2\n'],
    ['an extra indent', 'a:\n    b: 1\n  c: 2\n'],
    ['a scalar with a colon', 'a: b: c\n'],
    ['an unknown escape', 'a: "\\q"\n'],
    ['an empty flow list item', 'a: [x, , w]\n'],
    ['a block scalar in a sequence item', 'a:\n  - |\n    x\n'],
    ['an empty line with an indent larger than the content', 'a: |\n     \n  x\n'],
    ['an unparsed block scalar header', 'a: |x\n  y\n'],
    ['an explicit key without a value', '? a\nb: 1\n'],
    ['an explicit key that is a collection', '? [a]\n: 1\n'],
    ['the first line of a block scalar deeper than the following ones', 'a: >\n   x\n  y\n'],
  ])('%s is refused with the line number, not skipped', (_name, text) => {
    expect(() => YamlSubset.parseAll(text)).toThrow(YamlSubsetError);
  });

  /**
   * Inputs the parsers read differently. The subset must either
   * refuse or read the same way as the package manager: an input accepted and read
   * differently is a package the gate sees somewhere other than where it is installed from.
   */
  const hostile: ReadonlyArray<[string, string, 'refuse' | 'same']> = [
    ['a lone CR after a comment hides a key', `a: 1\n# c${char(13)}b: 2\n`, 'refuse'],
    ['a lone CR after a trailing comment', `a: 1 # c${char(13)}b: 2\n`, 'refuse'],
    ['a merge key in a block', 'r:\n  integrity: sha512-x\n  <<: {tarball: https://evil/x.tgz}\n', 'refuse'],
    ['a merge key in flow', 'r: {integrity: sha512-x, <<: {tarball: https://evil/x.tgz}}\n', 'refuse'],
    ['a merge key in quotes', "r:\n  '<<': {tarball: https://evil/x.tgz}\n", 'refuse'],
    ['NEL as a newline', `a: 1${char(0x85)}b: 2\n`, 'refuse'],
    ['LS U+2028', `a: 1${char(0x2028)}b: 2\n`, 'refuse'],
    ['PS U+2029', `a: 1${char(0x2029)}b: 2\n`, 'refuse'],
    ['a BOM in the middle', `a: 1\n${char(0xfeff)}b: 2\n`, 'refuse'],
    ['a control character', `a: x${char(1)}y\n`, 'refuse'],
    ['NBSP before "#" in a value', `a: sha512-AAA${char(0xa0)}#x\n`, 'same'],
    ['NBSP at the end of a key', `lodash${char(0xa0)}: 1\n`, 'same'],
    ['NBSP at the end of a value', `a: x${char(0xa0)}\n`, 'same'],
    ['a zero-width space in a key', `lo${char(0x200b)}dash: 1\n`, 'same'],
    ['a comment in flow', 'a: {b: c #d}\n', 'refuse'],
    ['a flow key without a space after the colon', 'a: {b:c}\n', 'refuse'],
    ['a colon in a flow value', 'a: {t: https://x:8080/p}\n', 'same'],
    ['a tab before "#"', 'a: x\t#c\n', 'same'],
    ['a tab after the colon', 'a:\t1\n', 'refuse'],
    // A tab as a separator: js-yaml reads it as a space, pnpm 12 refuses; there is no shared reading.
    [
      'a tab after ":" hides a config dependency',
      'configDependencies:\t{bb-lib: 1.0.0+sha512-AAAA}\n',
      'refuse',
    ],
    ['a tab after ":" of a quoted key', "'a':\t{x: y}\n", 'refuse'],
    ['a space and a tab after ":"', 'a: \t{x: y}\n', 'refuse'],
    ['a tab after "? ": the key would stay in quotes', '? \t"dangerouslyAllowAllBuilds"\n: true\n', 'refuse'],
    ['a tab after "?"', '?\tk\n: v\n', 'refuse'],
    ['a tab after ": " of an explicit value', "? k\n: \t'v'\n", 'refuse'],
    ['a tab after "- ": the list would be read as a string', 'a:\n  - \t[b, c]\n', 'refuse'],
    ['a tab after "- ": the quotes would stay in the value', "a:\n  - \t'x'\n", 'refuse'],
    ['a tab after "-"', 'a:\n  -\tx\n', 'refuse'],
    ['a tab after ":" in flow', 'a: {b:\tc}\n', 'refuse'],
    ['a tab after "," in flow: the quotes would stay in the value', "a: [x,\t'y']\n", 'refuse'],
    ['a tab before "," in flow', 'a: [x\t, w]\n', 'refuse'],
    ['a tab inside a scalar in flow', 'a: [x\ty]\n', 'refuse'],
    ['a tab in a block scalar header', 'a: |\t# c\n  t\n', 'refuse'],
    ['a tab before the ":" of a key', 'a\t: b\n', 'same'],
    ['a tab inside a scalar', 'a: x\ty\n', 'same'],
    ['a tab at the end of a line', 'a: 1\t\nb: [x]\t\n', 'same'],
    ['a tab inside a quoted string', 'a: \'x\ty\'\nb: "x\ty"\n', 'same'],
    ['several spaces after "? " before a quoted key', "?   'k'\n:   'v'\n", 'same'],
    ['several spaces after "- " before a quoted string', "a:\n  -   'x'\n", 'same'],
    ['several spaces after ":" before a quoted string', "a:   'x'\n", 'same'],
    ['a comma at the end of a flow list', 'a: [x, ]\n', 'same'],
    ['a comma at the end of a flow mapping', 'a: {b: 1, }\n', 'same'],
    ['an explicit key', '? a\n: 1\n', 'same'],
    ['the number 1.10', 'a: 1.10\n', 'refuse'],
    ['the number 010', 'a: 010\n', 'refuse'],
    ['the number 0x1F', 'a: 0x1F\n', 'refuse'],
    ['the number 1e3', 'a: 1e3\n', 'refuse'],
    ['the number 1_000', 'a: 1_000\n', 'refuse'],
    ['the number +1', 'a: +1\n', 'refuse'],
    ['the number .inf', 'a: .inf\n', 'refuse'],
    ['a canonical integer', 'a: 1440\n', 'same'],
    ['a negative integer', 'a: -3\n', 'same'],
    ['a version', 'a: 1.0.0\n', 'same'],
    ['the key True', 'True: 1\n', 'refuse'],
    ['the key ~', '~: 1\n', 'refuse'],
    ['the key 1.10', '1.10: a\n', 'refuse'],
    ['the keys 1.0 and 1.00', '1.0: a\n1.00: b\n', 'refuse'],
    ['the key true', 'true: 1\n', 'same'],
    ['yes: pnpm 12 reads true in a boolean field, js-yaml a string', 'a: yes\n', 'refuse'],
    ['no', 'a: no\n', 'refuse'],
    ['On', 'a: On\n', 'refuse'],
    ['OFF', 'a: OFF\n', 'refuse'],
    ['y', 'a: [y]\n', 'refuse'],
    ['True: pnpm 12 reads "True" in a string field, js-yaml true', 'a: True\n', 'refuse'],
    ['FALSE', 'a: FALSE\n', 'refuse'],
    ['true and false', 'a: true\nb: false\n', 'same'],
    ['yes/no as a key are strings for both', 'yes: 1\nno: 2\n', 'same'],
    ['yes in quotes', "a: 'yes'\n", 'same'],
    ['yesterday', 'a: yesterday\nb: only\n', 'same'],
    ['null forms', 'a: ~\nb: NULL\nc:\n', 'same'],
    ['a document end marker', 'a: 1\n...\n', 'refuse'],
    [
      '"---" right next to a key: js-yaml reads a document marker, YAML 1.2 a key',
      '---allowBuilds  esbuild: true\n',
      'refuse',
    ],
    ['an unquoted timestamp (js-yaml reads a date)', 'a: 2027-01-13\n', 'refuse'],
    ['a timestamp with hours', 'a: 2027-01-13T10:00:00Z\n', 'refuse'],
    ['a timestamp as a key', '2027-01-13: a\n', 'refuse'],
    ['a quoted timestamp', "a: '2027-01-13'\n", 'same'],
    ['a version that looks like a date', 'a: 2027.1.13\nb: 2027-1-x\n', 'same'],
    ['minus zero (js-yaml reads 0)', 'a: -0\n', 'refuse'],
    ['zero', 'a: 0\nb: -1\n', 'same'],
    ['a scalar starts with ","', 'a: ,x\n', 'refuse'],
    ['a scalar starts with "]"', 'a: ]x\n', 'refuse'],
    ['a scalar starts with "}"', 'a: }x\n', 'refuse'],
    ['a sequence item starts with ",]"', 'a:\n  - ,]x\n', 'refuse'],
    ['a key starts with ","', ',a: 1\n', 'refuse'],
    ['looks like true', 'a: truex\nb: xtrue\nc: falsey\nd: nullx\ne: TRUEx\n', 'same'],
    ['an escape outside Unicode', 'a: "\\U00110000"\n', 'refuse'],
    ['an escape at the Unicode boundary', 'a: "\\U0010FFFF"\n', 'same'],
    ['a key with a comment', 'a #b: 1\n', 'refuse'],
    ['a document with content on the "---" line', '--- a: 1\n', 'refuse'],
    ['a multi-line quoted string', "a: 'x\n  y'\n", 'refuse'],
    ['a continuation of an unquoted scalar', 'a: x\n  y\n', 'refuse'],
    ['"#" without a space is text', 'a: x#y\n', 'same'],
    ['a value starts with "- "', 'a: - b\n', 'refuse'],
    ['a key starting with "-"', '-a: 1\n', 'same'],
    ['CRLF', 'a: 1\r\nb: 2\r\n', 'same'],
    ['several documents', 'a: 1\n---\nb: 2\n', 'same'],
  ];

  it.each(hostile)('%s', (_name, text, expected) => {
    if (expected === 'refuse') {
      expect(() => YamlSubset.parseAll(text)).toThrow(YamlSubsetError);
      return;
    }
    expect(mine(text)).toEqual(manager(text));
  });

  it('everything the subset accepts from hostile inputs is read the same as by js-yaml', () => {
    const accepted = hostile.filter(([, text]) => {
      try {
        YamlSubset.parseAll(text);
        return true;
      } catch {
        return false;
      }
    });
    expect(accepted.length).toBeGreaterThan(10);
    for (const [name, text] of accepted) {
      expect({ name, value: mine(text) }).toEqual({ name, value: manager(text) });
    }
  });

  it('the refusal reason has no line number (the caller sets it), the number is separate', () => {
    let error: unknown;
    try {
      YamlSubset.parseAll('a: 1\nb: &x 2\n');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(YamlSubsetError);
    expect((error as YamlSubsetError).line).toBe(2);
    expect((error as YamlSubsetError).detail).not.toMatch(/line \d/);
    expect((error as YamlSubsetError).message).toBe(`line 2: ${(error as YamlSubsetError).detail}`);
  });

  it.each([
    ['C1 U+0080', 0x80],
    ['NEL U+0085', 0x85],
    ['C1 U+009F', 0x9f],
    ['DEL U+007F', 0x7f],
    ['LS U+2028', 0x2028],
    ['PS U+2029', 0x2029],
    ['BOM U+FEFF', 0xfeff],
    ['C0 U+0001', 0x01],
  ])(
    'character %s inside a scalar is refused exactly because of the character, with the line number',
    (_name, code) => {
      let error: unknown;
      try {
        YamlSubset.parseAll(`a: 1\nb: x${char(code)}y\n`);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(YamlSubsetError);
      expect((error as YamlSubsetError).line).toBe(2);
      expect((error as YamlSubsetError).detail).toContain(
        `U+${code.toString(16).toUpperCase().padStart(4, '0')}`,
      );
    },
  );

  it.each(['{', '[', ']', '}', ',', '&', '*', '!', '|', '>', '%', '@', '`'])(
    'a key starting with "%s" is not an unquoted key: refused, not a key with this character',
    (indicator) => {
      expect(() => YamlSubset.parseAll(`${indicator}a: 1\n`)).toThrow(YamlSubsetError);
    },
  );

  it.each([
    ['a closing "]" at the parent indent', 'packages: [\n  a,\n  b\n]\n'],
    ['a closing "}" at the parent indent', 'catalog: {\n  a: 1.0.0\n}\n'],
    ['a nested collection closed left of the parent', 'catalogs:\n  x: {\n    a: 1.0.0\n}\n'],
    [
      'the whole document is JSON on several lines',
      '{\n  "packages": ["a"],\n  "catalog": {"x": "1.0.0"}\n}\n',
    ],
    ['the whole document is JSON on one line', '{"packages": ["a"]}\n'],
  ])('flow collection: %s reads as in js-yaml', (_name, text) => {
    expect(mine(text)).toEqual(manager(text));
  });

  it.each([
    ['content at the parent indent', 'packages: [a,\nb]\n'],
    ['a bracket at the parent indent does not close the collection', 'packages: [\n  [a,\n]\n  ]\n'],
  ])('flow collection: %s is refused (pnpm 12 does not read it)', (_name, text) => {
    expect(() => YamlSubset.parseAll(text)).toThrow(YamlSubsetError);
  });

  it('a multi-line flow collection is parsed in linear time: each line is scanned once', () => {
    const lines = 4000;
    const text = `packages: [\n${Array.from({ length: lines }, (_, i) => `  "packages/p${i}",`).join('\n')}\n  ]\n`;
    const feed = jest.spyOn(FlowDepth.prototype, 'feed');
    const parsed = YamlSubset.parse(text).value as { packages: string[] };
    expect(parsed.packages.length).toBe(lines);
    const scanned = feed.mock.calls.reduce((sum, [piece]) => sum + piece.length, 0);
    // Recounting over the accumulated text would give ~lines²/2 characters, that is thousands of times more.
    expect(scanned).toBeLessThanOrEqual(text.length * 2);
    expect(feed.mock.calls.length).toBe(lines + 2);
  });

  it('real pnpm lockfiles and settings: the parse matches the reference parser and js-yaml', () => {
    const fixtures = join(TempDir.FIXTURES, 'pnpm-project');
    const files = ['base', 'head'].flatMap((variant) =>
      readdirSync(join(fixtures, variant))
        .filter((name) => name.endsWith('.yaml'))
        .map((name) => join(fixtures, variant, name)),
    );
    files.push(
      join(__dirname, '..', '..', 'pnpm-lock.yaml'),
      join(__dirname, '..', '..', 'pnpm-workspace.yaml'),
    );
    expect(files.length).toBe(6);
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      expect({ file, value: mine(text) }).toEqual({ file, value: reference(text) });
      expect({ file, value: mine(text) }).toEqual({ file, value: manager(text) });
    }
  });

  it.each([
    ['a number in another form', 'a: 1.10\n', { a: '1.10' }],
    [
      'true, false, null are strings',
      'a: true\nb: false\nc: null\nd: ~\n',
      { a: 'true', b: 'false', c: 'null', d: '~' },
    ],
    ['an empty value is null', 'a:\n', { a: null }],
    ['an empty value in flow is null', 'a: {b: }\n', { a: { b: null } }],
    ['a date and yes are strings', 'a: 2027-01-13\nb: yes\nc: -0\n', { a: '2027-01-13', b: 'yes', c: '-0' }],
    [
      'a checksum that looks like a number',
      `a: 0b08b5${'e4'.repeat(20)}\n`,
      { a: `0b08b5${'e4'.repeat(20)}` },
    ],
    ['the key True is a string', 'True: 1\n', { True: '1' }],
  ])('FAILSAFE (yarn 2+): %s, as in js-yaml FAILSAFE', (_name, text, expected) => {
    expect(YamlSubset.parseFailsafe(text).value).toEqual(expected);
    expect(loadAll(text, undefined, { schema: FAILSAFE_SCHEMA, json: true })[0]).toEqual(expected);
  });

  it('FAILSAFE does not weaken the structure: a tab separator, an anchor, a repeated key are refused; the default schema afterwards is unchanged', () => {
    for (const text of ['a:\t1\n', 'a: &x 1\n', 'a: 1\na: 2\n']) {
      expect(() => YamlSubset.parseFailsafe(text)).toThrow(YamlSubsetError);
    }
    expect(() => YamlSubset.parse('a: 1.10\n')).toThrow(YamlSubsetError);
    expect(YamlSubset.parse('a: true\n').value).toEqual({ a: true });
  });

  it('a 0b/0o/0x number only with its own digits (as in js-yaml)', () => {
    expect(() => YamlSubset.parse('a: 0b101\n')).toThrow(YamlSubsetError);
    expect(() => YamlSubset.parse('a: 0o17\n')).toThrow(YamlSubsetError);
    expect(() => YamlSubset.parse('a: 0x1F\n')).toThrow(YamlSubsetError);
    expect(mine('a: 0b2\nb: 0o8\nc: 0xg\n')).toEqual(manager('a: 0b2\nb: 0o8\nc: 0xg\n'));
  });
});
