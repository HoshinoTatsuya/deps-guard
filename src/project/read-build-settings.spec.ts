import { InputUnreadableError } from '../input-unreadable.error';
import { RuleContextOf } from '../testing/rule-context-of';
import { TempDir } from '../testing/temp-dir';
import type { BuildSettings } from '../types/build-settings.type';
import { ReadBuildSettings } from './read-build-settings';

/**
 * Decisions on install scripts come exactly from the sources the manager of this
 * version reads; the pnpm major comes from `packageManager` or
 * `devEngines.packageManager`.
 */
describe('ReadBuildSettings', () => {
  let dir: string;

  beforeEach(() => {
    dir = TempDir.create();
  });

  afterEach(() => {
    TempDir.remove(dir);
  });

  const read = (
    json: Record<string, unknown>,
    kind: 'pnpm' | 'npm' | 'yarn' | 'yarn-berry' = 'pnpm',
    workspace: Record<string, unknown> = {},
    files: Record<string, string> = {},
    berryFormat?: number,
  ): BuildSettings => {
    TempDir.write(dir, files);
    return ReadBuildSettings.read(dir, RuleContextOf.manifest(json), kind, workspace, berryFormat);
  };

  const plain = (settings: BuildSettings) => ({
    ...settings,
    allow: [...settings.allow].sort(),
    deny: [...settings.deny].sort(),
  });

  it.each([
    [{ packageManager: 'pnpm@12.4.1' }, 12],
    [{ packageManager: 'pnpm@9.15.0+sha512.abc' }, 9],
    [{ packageManager: 'pnpm@10.0.0' }, 10],
    [{ packageManager: 'xpnpm@12.4.1' }, undefined],
    [{ packageManager: 'pnpm@12.4' }, undefined],
    [{ packageManager: 'pnpm@12' }, undefined],
    [{ packageManager: 'yarn@1.22.22' }, undefined],
    [{ packageManager: 1 }, undefined],
    [{ devEngines: { packageManager: { name: 'pnpm', version: '11.1.3' } } }, 11],
    [{ devEngines: { packageManager: { name: 'pnpm', version: '^11.1.3' } } }, 11],
    [
      {
        devEngines: {
          packageManager: [
            { name: 'npm', version: '10.0.0' },
            { name: 'pnpm', version: '9.1.0' },
          ],
        },
      },
      9,
    ],
    [{ devEngines: { packageManager: { name: 'pnpm', version: '>=11.1.3' } } }, undefined],
    [{ devEngines: { packageManager: { name: 'pnpm', version: '11.1.3 || 12.0.0' } } }, undefined],
    [{ devEngines: { packageManager: { name: 'pnpm', version: 'x11.1.3' } } }, undefined],
    [{ devEngines: { packageManager: { name: 'pnpm', version: '11.1' } } }, undefined],
    [{ devEngines: { packageManager: { name: 'pnpm', version: '11.1.3x' } } }, undefined],
    [{ devEngines: { packageManager: { name: 'pnpm', version: '0.1.0' } } }, undefined],
    [{ devEngines: { packageManager: { name: 'yarn', version: '11.1.3' } } }, undefined],
    [{ devEngines: { packageManager: null } }, undefined],
    [{}, undefined],
  ])('pnpm major: %j → %s', (json, major) => {
    expect(read(json).pnpmMajor).toBe(major);
  });

  it('pnpm 12: only pnpm-workspace.yaml: allowBuilds, dangerouslyAllowAllBuilds, ignoreScripts; the rest "does not read it"', () => {
    const settings = read(
      { packageManager: 'pnpm@12.4.1', pnpm: { onlyBuiltDependencies: ['field'] } },
      'pnpm',
      {
        allowBuilds: { good: true, bad: false, stub: 'set this to true or false' },
        onlyBuiltDependencies: ['old'],
        ignoreScripts: false,
        dangerouslyAllowAllBuilds: false,
      },
      { '.npmrc': 'ignore-scripts=true\n' },
    );
    expect(plain(settings)).toEqual({
      manager: 'pnpm',
      pnpmMajor: 12,
      pnpmVersion: '12.4',
      allow: ['good'],
      deny: ['bad'],
      hasOnlyBuiltDependencies: false,
      allowAll: false,
      ignoreScripts: false,
      sources: ['pnpm-workspace.yaml'],
      unread: [
        'pnpm-workspace.yaml: allowBuilds.stub = "set this to true or false" — no decision (true or false is required)',
        'pnpm-workspace.yaml: onlyBuiltDependencies (pnpm 12 does not read it)',
        'package.json (pnpm): onlyBuiltDependencies (pnpm 12 does not read it)',
        '.npmrc: ignore-scripts (pnpm 12 does not read it)',
      ],
    });
  });

  it.each([
    [{ dangerouslyAllowAllBuilds: true }, { allowAll: true, ignoreScripts: false }],
    [{ ignoreScripts: true }, { allowAll: false, ignoreScripts: true }],
    [
      { dangerouslyAllowAllBuilds: false, ignoreScripts: false },
      { allowAll: false, ignoreScripts: false },
    ],
  ])('pnpm 12: flags %j', (workspace, expected) => {
    expect(read({ packageManager: 'pnpm@12.4.1' }, 'pnpm', workspace)).toMatchObject(expected);
  });

  it('pnpm 9: the pnpm field of package.json and .npmrc; pnpm-workspace.yaml is not read', () => {
    const settings = read(
      {
        packageManager: 'pnpm@9.15.0',
        pnpm: { onlyBuiltDependencies: ['a'], neverBuiltDependencies: ['b'], allowBuilds: { c: true } },
      },
      'pnpm',
      { allowBuilds: { d: true } },
      { '.npmrc': 'dangerously-allow-all-builds=true\n' },
    );
    expect(plain(settings)).toMatchObject({
      allow: ['a'],
      deny: ['b'],
      hasOnlyBuiltDependencies: true,
      allowAll: false,
      sources: ['package.json (pnpm)'],
      unread: [
        'pnpm-workspace.yaml: allowBuilds (pnpm 9 does not read it)',
        'package.json (pnpm): allowBuilds (pnpm 9 does not read it)',
        '.npmrc: dangerously-allow-all-builds (pnpm 9 does not read it)',
      ],
    });
    expect(
      read({ packageManager: 'pnpm@9.15.0' }, 'pnpm', {}, { '.npmrc': 'ignore-scripts=true\n' })
        .ignoreScripts,
    ).toBe(true);
  });

  it('pnpm 9: onlyBuiltDependenciesFile is a list from a file; not a path or a broken file is refused', () => {
    const settings = read(
      { packageManager: 'pnpm@9.15.0', pnpm: { onlyBuiltDependenciesFile: 'allowed.json' } },
      'pnpm',
      {},
      { 'allowed.json': '["x", "y"]' },
    );
    expect(plain(settings)).toMatchObject({ allow: ['x', 'y'], hasOnlyBuiltDependencies: true });
    expect(() => read({ packageManager: 'pnpm@9.15.0', pnpm: { onlyBuiltDependenciesFile: ' ' } })).toThrow(
      InputUnreadableError,
    );
    expect(() => read({ packageManager: 'pnpm@9.15.0', pnpm: { onlyBuiltDependenciesFile: 1 } })).toThrow(
      InputUnreadableError,
    );
    expect(() =>
      read({ packageManager: 'pnpm@9.15.0', pnpm: { onlyBuiltDependenciesFile: 'none.json' } }),
    ).toThrow(/onlyBuiltDependenciesFile not read/);
  });

  it('pnpm 10 and an unpinned version: all sources at once', () => {
    const settings = read(
      { packageManager: 'pnpm@10.33.3', pnpm: { neverBuiltDependencies: ['n'] } },
      'pnpm',
      { allowBuilds: { a: true }, ignoredBuiltDependencies: ['i'] },
      { '.npmrc': 'dangerously-allow-all-builds=true\n' },
    );
    expect(plain(settings)).toMatchObject({
      pnpmMajor: 10,
      allow: ['a'],
      deny: ['i', 'n'],
      allowAll: true,
      sources: ['pnpm-workspace.yaml', 'package.json (pnpm)'],
      unread: [],
    });
    expect(read({}, 'pnpm', { allowBuilds: { a: true } }).unread).toEqual([]);
  });

  it.each([
    [{ allowBuilds: ['a'] }, 'allowBuilds: expected a mapping'],
    [{ allowBuilds: 'a' }, 'allowBuilds: expected a mapping'],
    [{ allowBuilds: { a: 1 } }, 'allowBuilds.a: expected true or false'],
    [{ ignoreScripts: 'yes' }, 'ignoreScripts: expected true or false'],
    [{ dangerouslyAllowAllBuilds: 1 }, 'dangerouslyAllowAllBuilds: expected true or false'],
    [{ onlyBuiltDependencies: 'a' }, 'onlyBuiltDependencies: expected a list of names'],
    [{ onlyBuiltDependencies: ['a', 1] }, 'onlyBuiltDependencies: expected a list of names'],
  ])('pnpm 10: an invalid shape %j is refused', (workspace, message) => {
    expect(() => read({ packageManager: 'pnpm@10.0.0' }, 'pnpm', workspace)).toThrow(message);
  });

  /**
   * pnpm 12.11+: `permissions.<key>.build`. The table is the answers of the real pnpm
   * 12.11.0 and 12.21.0 (a postinstall marker and `pnpm permissions`) to the same
   * pnpm-workspace.yaml; pnpm 12.10.1 does not read `permissions` ("not
   * recognized", the script did not run).
   */
  describe('pnpm 12.11+: permissions', () => {
    const decided = (workspace: Record<string, unknown>, packageManager = 'pnpm@12.21.0') => {
      const settings = plain(read({ packageManager }, 'pnpm', workspace));
      return { allow: settings.allow, deny: settings.deny, unread: settings.unread };
    };

    it.each([
      [
        'allowBuilds: false + permissions.build: true: allowed',
        { allowBuilds: { a: false }, permissions: { a: { build: true } } },
        ['a'],
        [],
      ],
      ['only permissions.build: true: allowed', { permissions: { a: { build: true } } }, ['a'], []],
      [
        'allowBuilds: true + permissions.build: false: forbidden',
        { allowBuilds: { a: true }, permissions: { a: { build: false } } },
        [],
        ['a'],
      ],
      ['only permissions.build: false: forbidden', { permissions: { a: { build: false } } }, [], ['a']],
      [
        'permissions without build: allowBuilds decides',
        { allowBuilds: { a: true }, permissions: { a: { skills: [] } } },
        ['a'],
        [],
      ],
      [
        'build: null: allowBuilds decides',
        { allowBuilds: { a: true }, permissions: { a: { build: null } } },
        ['a'],
        [],
      ],
      [
        'permissions of another package do not touch allowBuilds',
        { allowBuilds: { a: true }, permissions: { b: { build: true } } },
        ['a', 'b'],
        [],
      ],
      ['a key with a version', { permissions: { 'a@1.0.0': { build: true } } }, ['a@1.0.0'], []],
      [
        'permissions: {} and null: allowBuilds decides',
        { allowBuilds: { a: true }, permissions: {} },
        ['a'],
        [],
      ],
      [
        'different keys of one package: both decisions are recorded',
        { allowBuilds: { 'a@1.0.0': false }, permissions: { a: { build: true } } },
        ['a'],
        ['a@1.0.0'],
      ],
    ])('%s', (_name, workspace, allow, deny) => {
      expect(decided(workspace)).toEqual({ allow, deny, unread: [] });
    });

    it('a string instead of a boolean (and the placeholder) is no decision, named', () => {
      expect(
        decided({ permissions: { a: { build: 'true' }, b: { build: 'set this to true or false' } } }),
      ).toEqual({
        allow: [],
        deny: [],
        unread: [
          'pnpm-workspace.yaml: permissions.a.build = "true" — no decision (true or false is required)',
          'pnpm-workspace.yaml: permissions.b.build = "set this to true or false" — no decision (true or false is required)',
        ],
      });
    });

    it.each([
      [{ permissions: { a: true } }, 'permissions.a: expected a mapping of capabilities'],
      [{ permissions: { a: { build: 1 } } }, 'permissions.a.build: expected true or false'],
      [{ permissions: ['a'] }, 'permissions: expected a mapping'],
    ])('%j is refused (pnpm answers ERR_PNPM_INVALID_SETTING)', (workspace, message) => {
      expect(() => read({ packageManager: 'pnpm@12.21.0' }, 'pnpm', workspace)).toThrow(message);
    });

    it.each([
      [
        'pnpm@12.10.1',
        [],
        ['pnpm-workspace.yaml: permissions (pnpm 12.10 does not read it; 12.11+ is required)'],
      ],
      [
        'pnpm@11.1.3',
        [],
        ['pnpm-workspace.yaml: permissions (pnpm 11.1 does not read it; 12.11+ is required)'],
      ],
      ['pnpm@12.11.0', ['a'], []],
      ['pnpm@13.0.0', ['a'], []],
    ])('%s: permissions.build is read: %j', (packageManager, allow, unread) => {
      expect(decided({ permissions: { a: { build: true } } }, packageManager)).toEqual({
        allow,
        deny: [],
        unread,
      });
    });

    it('devEngines ^12.11.0 reads permissions, ^12.0.0 does not (not every allowed version reads it); without a pin, all sources', () => {
      const engines = (version: string) => ({ devEngines: { packageManager: { name: 'pnpm', version } } });
      expect(plain(read(engines('^12.11.0'), 'pnpm', { permissions: { a: { build: true } } })).allow).toEqual(
        ['a'],
      );
      expect(plain(read(engines('^12.0.0'), 'pnpm', { permissions: { a: { build: true } } }))).toMatchObject({
        allow: [],
        unread: ['pnpm-workspace.yaml: permissions (pnpm 12.0 does not read it; 12.11+ is required)'],
      });
      expect(plain(read({}, 'pnpm', { permissions: { a: { build: true } } })).allow).toEqual(['a']);
    });
  });

  it('null and a missing key are neither a decision nor a source', () => {
    const settings = read({ packageManager: 'pnpm@12.4.1', pnpm: [] }, 'pnpm', { allowBuilds: null });
    expect(plain(settings)).toMatchObject({ allow: [], deny: [], sources: [], unread: [] });
  });

  it('npm: ignore-scripts from .npmrc; .yarnrc and pnpm-workspace.yaml are not read', () => {
    expect(
      read({}, 'npm', { ignoreScripts: true }, { '.npmrc': 'ignore-scripts=true\n' }).ignoreScripts,
    ).toBe(true);
    expect(read({}, 'npm', {}, { '.npmrc': 'ignore-scripts=false\n' }).ignoreScripts).toBe(false);
    const fromYarnrc = read({}, 'npm', {}, { '.npmrc': 'x=1\n', '.yarnrc': 'ignore-scripts true\n' });
    expect(fromYarnrc).toEqual({
      manager: 'npm',
      allow: new Set(),
      deny: new Set(),
      hasOnlyBuiltDependencies: false,
      allowAll: false,
      ignoreScripts: false,
      sources: [],
      unread: [],
    });
  });

  it('yarn: ignore-scripts from .yarnrc; in .npmrc "does not read it"', () => {
    expect(read({}, 'yarn', {}, { '.yarnrc': 'ignore-scripts true\n' })).toMatchObject({
      ignoreScripts: true,
      unread: [],
    });
    expect(read({}, 'yarn', {}, { '.yarnrc': 'ignore-scripts false\n' }).ignoreScripts).toBe(false);
    expect(read({}, 'yarn', {}, { '.npmrc': 'ignore-scripts=true\n' })).toMatchObject({
      ignoreScripts: false,
      unread: [expect.stringContaining('.npmrc: ignore-scripts')],
    });
    expect(read({}, 'yarn', {}, { '.npmrc': 'registry=https://r.example/\n' }).unread).toEqual([]);
  });

  it('a key in a .npmrc section and a nested .yarnrc key are refused, not a decision', () => {
    expect(() =>
      read({}, 'npm', {}, { '.npmrc': 'ignore-scripts=false\n[ci]\nignore-scripts=true\n' }),
    ).toThrow(InputUnreadableError);
    expect(() => read({}, 'yarn', {}, { '.yarnrc': 'ci:\n  ignore-scripts true\n' })).toThrow(
      InputUnreadableError,
    );
  });

  describe('yarn 2+', () => {
    it('enableScripts by default: everyone\'s scripts; built: true/false are decisions; .npmrc and .yarnrc "do not read it"', () => {
      const settings = read(
        { dependenciesMeta: { a: { built: true }, 'b@1.0.0': { built: false }, c: { optional: true } } },
        'yarn-berry',
        {},
        { '.npmrc': 'ignore-scripts=true\n', '.yarnrc': 'ignore-scripts true\n' },
      );
      expect(plain(settings)).toEqual({
        manager: 'yarn-berry',
        allow: ['a'],
        deny: ['b@1.0.0'],
        hasOnlyBuiltDependencies: false,
        allowAll: false,
        ignoreScripts: false,
        execGated: false,
        sources: ['package.json'],
        unread: [
          expect.stringContaining('.npmrc: ignore-scripts (yarn 2+'),
          expect.stringContaining('.yarnrc: ignore-scripts (yarn 2+'),
        ],
      });
    });

    it.each([
      ['enableScripts: false\n', true, ['.yarnrc.yml'], []],
      ['enableScripts: true\n', false, ['.yarnrc.yml'], []],
      [
        `enableScripts: "${'$'}{X:-false}"\n`,
        false,
        [],
        [expect.stringContaining('from an environment variable')],
      ],
      ['nodeLinker: pnp\n', false, [], []],
    ])('%j: the others are forbidden: %s', (yml, blocked, sources, unread) => {
      expect(read({}, 'yarn-berry', {}, { '.yarnrc.yml': yml })).toMatchObject({
        hasOnlyBuiltDependencies: blocked,
        sources,
        unread,
      });
    });

    /**
     * Without enableScripts the yarn.lock format decides. Measured on the real yarn:
     * 4.13.0 (format 8) runs the postinstall of both packages, 4.14.0/4.14.1
     * (9) and 4.15.0/4.18.1 (10) run none; yarn 4.18.1 on a format 8 file
     * appends `enableScripts: true`, and with `--immutable` (CI) refuses;
     * yarn 4.13.0 on a format 10 file with `--immutable` refuses.
     */
    it.each([
      [8, '', false, false],
      [9, '', true, true],
      [10, '', true, true],
      [10, 'enableScripts: true\n', false, true],
      [10, 'enableScripts: false\n', true, true],
      [10, 'enableImmutableInstalls: false\n', false, false],
      [10, `enableImmutableInstalls: "${'$'}{CI_IMMUTABLE}"\n`, false, false],
      [undefined, '', false, false],
    ])(
      'format %s, %j: the others are forbidden: %s, exec: by the script setting: %s',
      (format, yml, blocked, gated) => {
        expect(
          read({}, 'yarn-berry', {}, yml === '' ? {} : { '.yarnrc.yml': yml }, format as number | undefined),
        ).toMatchObject({ hasOnlyBuiltDependencies: blocked, execGated: gated });
      },
    );

    it('format 10 without enableScripts: forbidden by default (marked), immutability turned off: named', () => {
      expect(read({}, 'yarn-berry', {}, {}, 10)).toMatchObject({
        blockedByDefault: true,
        sources: [],
        unread: [],
      });
      expect(
        read({}, 'yarn-berry', {}, { '.yarnrc.yml': 'enableImmutableInstalls: false\n' }, 10).unread,
      ).toEqual([
        expect.stringContaining(
          'enableImmutableInstalls false — yarn older than 4.14 will install yarn.lock of format 10',
        ),
      ]);
      expect(
        read({}, 'yarn-berry', {}, { '.yarnrc.yml': 'enableScripts: false\n' }, 10).blockedByDefault,
      ).toBeUndefined();
    });

    it.each([
      [{ dependenciesMeta: [] }, 'dependenciesMeta: expected a mapping'],
      [{ dependenciesMeta: { a: true } }, 'dependenciesMeta.a: expected a mapping'],
      [{ dependenciesMeta: { a: { built: 'true' } } }, 'dependenciesMeta.a.built: expected true or false'],
    ])('%j is refused', (json, message) => {
      expect(() => read(json, 'yarn-berry')).toThrow(message);
    });
  });
});
