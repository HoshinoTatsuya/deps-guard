import { createHash } from 'node:crypto';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { InputUnreadableError } from '../input-unreadable.error';
import { TempDir } from '../testing/temp-dir';
import { YarnToolchain } from './yarn-toolchain';

/**
 * yarn 2+ `.yarnrc.yml`: `yarnPath` and `plugins` are code from the repository run by
 * any yarn command (measured on yarn 4.0.2 and 3.4.1), and the dependencies of
 * `packageExtensions` are identities of a new dependency.
 */
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

describe('YarnToolchain', () => {
  let dir: string;

  beforeEach(() => {
    dir = TempDir.create({
      '.yarn/releases/yarn-4.0.2.cjs': 'yarn',
      '.yarn/plugins/a.cjs': 'plugin a',
      'plug.cjs': 'plugin b',
    });
  });

  afterEach(() => {
    TempDir.remove(dir);
  });

  const entries = (yml: string) => {
    TempDir.write(dir, { '.yarnrc.yml': yml });
    return YarnToolchain.onDisk(dir).map((entry) => [entry.name, entry.line]);
  };

  const refusal = (yml: string): InputUnreadableError => {
    let error: unknown;
    try {
      entries(yml);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(InputUnreadableError);
    return error as InputUnreadableError;
  };

  it('yarnPath, plugins (as a string and path:), packageExtensions dependencies are identities with a path, a hash and a line', () => {
    expect(
      entries(
        [
          'yarnPath: .yarn/releases/yarn-4.0.2.cjs',
          'plugins:',
          '  - path: .yarn/plugins/a.cjs',
          '    spec: "@yarnpkg/plugin-a"',
          '  - ./plug.cjs',
          'packageExtensions:',
          '  "aa-lib@*":',
          '    dependencies:',
          '      bb-lib: "1.0.0"',
          '      cc: "https://h.example/cc.tgz"',
          '    peerDependencies:',
          '      react: "*"',
          '',
        ].join('\n'),
      ),
    ).toEqual([
      [`yarnPath@.yarn/releases/yarn-4.0.2.cjs#sha256=${sha('yarn')}`, 1],
      [`plugin@.yarn/plugins/a.cjs#sha256=${sha('plugin a')}`, 2],
      [`plugin@plug.cjs#sha256=${sha('plugin b')}`, 2],
      ['bb-lib', 9],
      ['cc@https://h.example/cc.tgz', 10],
    ]);
  });

  it('a change of the file contents is another identity; no .yarnrc.yml gives no identities', () => {
    const before = entries('yarnPath: .yarn/releases/yarn-4.0.2.cjs\n');
    TempDir.write(dir, { '.yarn/releases/yarn-4.0.2.cjs': 'yarn with a replacement' });
    expect(YarnToolchain.onDisk(dir).map((entry) => entry.name)).not.toEqual(before.map(([name]) => name));
    TempDir.remove(dir);
    dir = TempDir.create();
    expect(YarnToolchain.onDisk(dir)).toEqual([]);
  });

  it.each([
    ['yarnPath outside the repository', 'yarnPath: ../yarn.cjs\n', 1],
    ['yarnPath absolute', 'yarnPath: /usr/lib/yarn.cjs\n', 1],
    ['yarnPath with no file', 'yarnPath: .yarn/releases/none.cjs\n', 1],
    ['a plugin without path, by URL', 'plugins:\n  - spec: "https://h.example/p.js"\n', 1],
    ['a plugin not in the form', 'plugins:\n  - {a: b}\n', 1],
    ['plugins not a list', 'plugins: x\n', 1],
    [
      'packageExtensions: an unknown field',
      'packageExtensions:\n  "a@*":\n    scripts:\n      postinstall: x\n',
      2,
    ],
    [
      'packageExtensions: a dependency that is not a string',
      'packageExtensions:\n  "a@*":\n    dependencies:\n      b: [1]\n',
      4,
    ],
  ])('%s is "not read" with the line', (_name, yml, line) => {
    const error = refusal(yml);
    expect(error.path).toBe('.yarnrc.yml');
    expect(error.line).toBe(line);
  });

  it.each(['yarnPath: ../yarn.cjs\n', 'yarnPath: /usr/lib/yarn.cjs\n', 'plugins:\n  - ../p.cjs\n'])(
    '%j is refused exactly as "outside the repository", without trying to read the file',
    (yml) => {
      expect(refusal(yml).message).toMatch(/outside the repository: the gate does not see it$/);
    },
  );

  it('a link to a file outside the root is not read', () => {
    const outside = TempDir.create({ 'yarn.cjs': 'foreign code' });
    try {
      symlinkSync(join(outside, 'yarn.cjs'), join(dir, 'linked.cjs'));
      expect(refusal('yarnPath: linked.cjs\n').message).toContain('not read');
    } finally {
      TempDir.remove(outside);
    }
  });
});
