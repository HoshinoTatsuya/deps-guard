import { InputUnreadableError } from '../input-unreadable.error';
import { ConfigDependencies } from './config-dependencies';
import { PnpmWorkspace } from './pnpm-workspace';

describe('ConfigDependencies', () => {
  const of = (text: string) => ConfigDependencies.of(PnpmWorkspace.parse(text));

  it('the name, the specifier and the line of each entry', () => {
    expect(of("allowBuilds: {}\nconfigDependencies:\n  a: '1.0.0+sha512-x'\n  '@s/b': 2.0.0\n")).toEqual([
      { name: 'a', specifier: '1.0.0+sha512-x', line: 3 },
      { name: '@s/b', specifier: '2.0.0', line: 4 },
    ]);
  });

  it('no section, an empty section, no file: empty', () => {
    expect(of('allowBuilds: {}\n')).toEqual([]);
    expect(of('configDependencies:\n')).toEqual([]);
    expect(of('configDependencies: {}\n')).toEqual([]);
    expect(ConfigDependencies.of(undefined)).toEqual([]);
  });

  it('an entry line without a number has no line field (a flow entry)', () => {
    expect(of("configDependencies: {a: '1.0.0'}\n")).toEqual([{ name: 'a', specifier: '1.0.0' }]);
  });

  it.each([
    ['a list', 'configDependencies:\n  - a\n'],
    ['a string', 'configDependencies: a\n'],
    ['a non-string in a value', 'configDependencies:\n  a: 1\n  b: {x: 1}\n'],
    ['a boolean in a value', 'configDependencies:\n  a: true\n'],
  ])('%s is refused with the path and the section line', (_name, text) => {
    let error: unknown;
    try {
      ConfigDependencies.of(PnpmWorkspace.parse(text), 'base:pnpm-workspace.yaml');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(InputUnreadableError);
    expect((error as InputUnreadableError).path).toBe('base:pnpm-workspace.yaml');
    expect((error as InputUnreadableError).line).toBe(1);
  });
});
