import { InputUnreadableError } from '../input-unreadable.error';
import { RcFile } from './rc-file';

/**
 * `.npmrc` (ini, as the `ini` package reads it for npm, pnpm before 11 and yarn 1) and
 * `.yarnrc` (the yarn 1 format): the needed top-level keys, the way the manager
 * sees them; forms the managers read differently are refused.
 */
const WANTED = new Set(['ignore-scripts', 'registry', '@scope:registry']);
const wanted = (key: string): boolean => WANTED.has(key);

const npmrc = (text: string): Record<string, [string, number]> =>
  Object.fromEntries(
    [...RcFile.parse(text, '.npmrc', wanted)].map(([key, { value, line }]) => [key, [value, line]]),
  );

const yarnrc = (text: string): Record<string, [string, number]> =>
  Object.fromEntries(
    [...RcFile.parse(text, '.yarnrc', wanted)].map(([key, { value, line }]) => [key, [value, line]]),
  );

const refusal = (read: () => unknown): InputUnreadableError => {
  let error: unknown;
  try {
    read();
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(InputUnreadableError);
  return error as InputUnreadableError;
};

describe('RcFile: .npmrc', () => {
  it.each([
    ['key = value', 'registry=https://r.example/\n', { registry: ['https://r.example/', 1] }],
    ['spaces around "="', '  registry =  https://r.example/  \n', { registry: ['https://r.example/', 1] }],
    ['a key in double quotes', '"registry"=https://r.example/\n', { registry: ['https://r.example/', 1] }],
    ['a value in double quotes', 'registry="https://r.example/"\n', { registry: ['https://r.example/', 1] }],
    ['a value in single quotes', "registry='https://r.example/'\n", { registry: ['https://r.example/', 1] }],
    ['a key without "=" is true', 'ignore-scripts\n', { 'ignore-scripts': ['true', 1] }],
    ['a tail after ";" is a comment', 'ignore-scripts=true ; note\n', { 'ignore-scripts': ['true', 1] }],
    ['a tail after "#" is a comment', 'ignore-scripts=true#x\n', { 'ignore-scripts': ['true', 1] }],
    [
      'an escaped ";" is a character',
      'registry=https://r.example/a\\;b\n',
      { registry: ['https://r.example/a;b', 1] },
    ],
    [
      'a repeat: the last one',
      'registry=https://a.example/\nregistry=https://b.example/\n',
      { registry: ['https://b.example/', 2] },
    ],
    [
      'a comment line with ";" and "#"',
      ';registry=https://a.example/\n  # registry=https://b.example/\n',
      {},
    ],
    [
      'a lone CR splits lines, as in ini',
      'x=1\rregistry=https://evil.example/\n',
      { registry: ['https://evil.example/', 2] },
    ],
    ['CRLF', 'x=1\r\nregistry=https://r.example/\r\n', { registry: ['https://r.example/', 2] }],
    ['a scope key', '@scope:registry=https://s.example/\n', { '@scope:registry': ['https://s.example/', 1] }],
    [
      'a key before a section is read',
      'registry=https://r.example/\n[ci]\nother=1\n',
      { registry: ['https://r.example/', 1] },
    ],
  ])('%s', (_name, text, expected) => {
    expect(npmrc(text)).toEqual(expected);
  });

  it.each([
    ['ignore-scripts in a section', 'ignore-scripts=false\n[ci]\nignore-scripts=true\n', 3],
    [
      'registry in a section',
      'registry=https://registry.npmjs.org/\n[x]\nregistry=https://evil.example/\n',
      3,
    ],
    ['an indented section', '  [ci]\nregistry=https://evil.example/\n', 2],
    ['an array key', 'registry[]=https://a.example/\n', 1],
  ])('%s is refused with the line number: managers read it differently', (_name, text, line) => {
    const error = refusal(() => npmrc(text));
    expect(error.path).toBe('.npmrc');
    expect(error.line).toBe(line);
  });

  it('keys that are not needed (tokens) are neither parsed nor returned, even in a section and not in the format', () => {
    const secret = 'npm_SECRETVALUE0123456789';
    const text = [
      `//registry.npmjs.org/:_authToken=${secret}`,
      `_auth=${secret}`,
      `"//h.example/:_password"="${secret}"`,
      '[section]',
      `//other.example/:_authToken=${secret}`,
      `${secret}`,
    ].join('\n');
    const result = RcFile.parse(text, '.npmrc', wanted);
    expect([...result.keys()]).toEqual([]);
    expect(JSON.stringify([...result])).not.toContain(secret);
  });
});

describe('RcFile: .yarnrc', () => {
  it.each([
    ['key value', 'ignore-scripts true\n', { 'ignore-scripts': ['true', 1] }],
    ['a key in quotes', '"ignore-scripts" true\n', { 'ignore-scripts': ['true', 1] }],
    ['a key with "--"', '--ignore-scripts true\n', { 'ignore-scripts': ['true', 1] }],
    ['a value in quotes', 'registry "https://r.example/"\n', { registry: ['https://r.example/', 1] }],
    ['a comment at the end', 'ignore-scripts true # note\n', { 'ignore-scripts': ['true', 1] }],
    [
      'a repeat: the last one',
      'ignore-scripts false\nignore-scripts true\n',
      { 'ignore-scripts': ['true', 2] },
    ],
    ['a comment line', '# ignore-scripts true\n', {}],
    ['a nested block without needed keys', 'ci:\n  other true\n', {}],
  ])('%s', (_name, text, expected) => {
    expect(yarnrc(text)).toEqual(expected);
  });

  it.each([
    ['a nested key under "ci:"', 'ci:\n  ignore-scripts true\n', 2],
    ['an indented key', '  registry "https://evil.example/"\n', 1],
    ['a key without a value', 'ignore-scripts\n', 1],
    ['"key: value"', 'registry: "https://evil.example/"\n', 1],
    ['extra text after the value', 'ignore-scripts true false\n', 1],
  ])('%s is refused with the line number', (_name, text, line) => {
    const error = refusal(() => yarnrc(text));
    expect(error.path).toBe('.yarnrc');
    expect(error.line).toBe(line);
  });

  /** yarn 1 reads .yarnrc with a BOM (probe: `yarn config get registry` returns the value of the first line). */
  it('a BOM at the start of the file is not an indent: the first line is read', () => {
    expect([
      ...RcFile.parse('\uFEFFregistry "https://r.example/"\n', '.yarnrc', (key) => key === 'registry'),
    ]).toEqual([['registry', { value: 'https://r.example/', line: 1 }]]);
  });
});
