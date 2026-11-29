import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ParsePnpmLock } from '../lockfile/parse-pnpm-lock';
import { PnpmWorkspace } from '../project/pnpm-workspace';
import { RuleContextOf } from '../testing/rule-context-of';
import { TempDir } from '../testing/temp-dir';
import { LockMismatchRule } from './lock-mismatch.rule';

describe('LockMismatchRule', () => {
  const manifest = RuleContextOf.manifest({
    dependencies: { same: '1.0.0', changed: '^2.0.0', missing: '1.0.0' },
    devDependencies: { moved: '1.0.0' },
  });

  it('pnpm/npm: matching ones give no findings; missing in lock, another specifier, another field, extra in lock are violations', () => {
    const lock = RuleContextOf.lock([], {
      importers: {
        '.': {
          same: { field: 'dependencies', specifier: '1.0.0' },
          changed: { field: 'dependencies', specifier: '^1.0.0' },
          moved: { field: 'dependencies', specifier: '1.0.0' },
          extra: { field: 'dependencies', specifier: '1.0.0', line: 12 },
        },
      },
    });
    const outcome = LockMismatchRule.run(RuleContextOf.make({ manifests: [manifest], lock }));
    expect(
      outcome.findings.map((finding) => [finding.subject, finding.path, finding.reason.slice(0, 20)]),
    ).toEqual([
      ['changed', 'package.json', 'specifier differs: p'],
      ['missing', 'package.json', 'dependencies: "1.0.0'],
      ['moved', 'package.json', 'field differs: packa'],
      ['extra', 'pnpm-lock.yaml', 'present in pnpm-lock'],
    ]);
    expect(outcome.checked).toBe(5);
  });

  it('a consistent project gives no findings', () => {
    const lock = RuleContextOf.lock([], {
      importers: { '.': { a: { field: 'devDependencies', specifier: '1.0.0' } } },
    });
    const outcome = LockMismatchRule.run(
      RuleContextOf.make({ manifests: [RuleContextOf.manifest({ devDependencies: { a: '1.0.0' } })], lock }),
    );
    expect(outcome).toEqual({ findings: [], checked: 1 });
  });

  it('a workspace project without an entry in lock: its dependencies are violations', () => {
    const outcome = LockMismatchRule.run(
      RuleContextOf.make({
        manifests: [
          RuleContextOf.manifest({}),
          RuleContextOf.manifest({ dependencies: { a: '1.0.0' } }, 'packages/p'),
        ],
        lock: RuleContextOf.lock([]),
      }),
    );
    expect(outcome.findings.map((finding) => [finding.subject, finding.path])).toEqual([
      ['packages/p', 'packages/p/package.json'],
      ['a', 'packages/p/package.json'],
    ]);
  });

  it('a workspace project without dependencies and without an entry in lock is a violation too (the lockfile does not know it)', () => {
    const outcome = LockMismatchRule.run(
      RuleContextOf.make({
        manifests: [RuleContextOf.manifest({}), RuleContextOf.manifest({}, 'packages/empty')],
        lock: RuleContextOf.lock([]),
      }),
    );
    expect(outcome.findings.map((finding) => finding.subject)).toEqual(['packages/empty']);
  });

  it('a specifier from the lockfile overrides is consistent; a foreign specifier with overrides is not', () => {
    const run = (overrides: Record<string, string>): string[] =>
      LockMismatchRule.run(
        RuleContextOf.make({
          manifests: [RuleContextOf.manifest({ dependencies: { loc: 'file:./local', b: '^1.0.0' } })],
          lock: RuleContextOf.lock([], {
            overrides,
            importers: {
              '.': {
                loc: { field: 'dependencies', specifier: 'file:local2' },
                b: { field: 'dependencies', specifier: '1.0.1' },
              },
            },
          }),
        }),
      ).findings.map((finding) => finding.subject);
    expect(run({ loc: 'file:./local2', 'b@^1': '1.0.1' })).toEqual([]);
    expect(run({})).toEqual(['loc', 'b']);
    expect(run({ loc: 'file:./other', 'x>b': '1.0.1', 'bb@^1': '1.0.1' })).toEqual(['loc', 'b']);
  });

  it('excludeLinksFromLockfile: link: without an entry in lock is consistent; without the flag a violation', () => {
    const run = (linksOmitted: boolean): string[] =>
      LockMismatchRule.run(
        RuleContextOf.make({
          manifests: [RuleContextOf.manifest({ dependencies: { l: 'link:./l', r: '1.0.0' } })],
          lock: RuleContextOf.lock([], { linksOmitted, importers: { '.': {} } }),
        }),
      ).findings.map((finding) => finding.subject);
    expect(run(true)).toEqual(['r']);
    expect(run(false)).toEqual(['l', 'r']);
  });

  it('the link:/file: protocols are case-insensitive: LINK: with excludeLinksFromLockfile and FILE: in overrides are consistent', () => {
    const run = (dependencies: Record<string, string>, extra: Record<string, unknown>): string[] =>
      LockMismatchRule.run(
        RuleContextOf.make({
          manifests: [RuleContextOf.manifest({ dependencies })],
          lock: RuleContextOf.lock([], { importers: { '.': {} }, ...extra }),
        }),
      ).findings.map((finding) => finding.subject);
    expect(run({ l: 'LINK:./l' }, { linksOmitted: true })).toEqual([]);
    const overridden = (lockSpecifier: string): string[] =>
      LockMismatchRule.run(
        RuleContextOf.make({
          manifests: [RuleContextOf.manifest({ dependencies: { loc: 'file:./other' } })],
          lock: RuleContextOf.lock([], {
            overrides: { loc: 'FILE:other' },
            importers: { '.': { loc: { field: 'dependencies', specifier: lockSpecifier } } },
          }),
        }),
      ).findings.map((finding) => finding.subject);
    expect(overridden('file:other')).toEqual([]);
    expect(overridden('link:other')).toEqual(['loc']);
  });

  it('a dependency in two fields: the lockfile wrote one of them, consistent; a third field is not', () => {
    const manifest2 = RuleContextOf.manifest({
      dependencies: { a: '1.0.0' },
      devDependencies: { a: '1.0.0' },
      optionalDependencies: { o: '2.0.0' },
    });
    const run = (field: 'dependencies' | 'devDependencies' | 'optionalDependencies'): string[] =>
      LockMismatchRule.run(
        RuleContextOf.make({
          manifests: [manifest2],
          lock: RuleContextOf.lock([], {
            importers: {
              '.': {
                a: { field, specifier: '1.0.0' },
                o: { field: 'optionalDependencies', specifier: '2.0.0' },
              },
            },
          }),
        }),
      ).findings.map((finding) => `${finding.subject}: ${finding.reason.slice(0, 13)}`);
    expect(run('dependencies')).toEqual([]);
    expect(run('devDependencies')).toEqual([]);
    expect(run('optionalDependencies')).toEqual(['a: field differs']);
  });

  it('a dangling reference of the lockfile is a violation with the line', () => {
    const outcome = LockMismatchRule.run(
      RuleContextOf.make({
        manifests: [RuleContextOf.manifest({ dependencies: { a: '1.0.0' } })],
        lock: RuleContextOf.lock([], {
          importers: { '.': { a: { field: 'dependencies', specifier: '1.0.0', version: '1.0.0' } } },
          dangling: [{ importer: '.', name: 'a', version: '1.0.0', line: 9 }],
        }),
      }),
    );
    expect(outcome.findings.map((finding) => [finding.subject, finding.path, finding.line])).toEqual([
      ['a', 'pnpm-lock.yaml', 9],
    ]);
    expect(outcome.checked).toBe(2);
  });

  it('a dependency name that is an Object.prototype property: "not in lock", not a false match', () => {
    const outcome = LockMismatchRule.run(
      RuleContextOf.make({
        manifests: [RuleContextOf.manifest({ dependencies: { constructor: '1.0.0', toString: '1.0.0' } })],
        lock: RuleContextOf.lock([], { importers: { '.': {} } }),
      }),
    );
    expect(outcome.findings.map((finding) => finding.reason.slice(0, 31))).toEqual([
      'dependencies: "1.0.0" is not in',
      'dependencies: "1.0.0" is not in',
    ]);
  });

  it('yarn: comparison by the name@specifier selector', () => {
    const lock = RuleContextOf.lock([], {
      kind: 'yarn',
      path: 'yarn.lock',
      selectors: new Set(['same@1.0.0', 'changed@^1.0.0', 'moved@1.0.0']),
    });
    const { importers: _ignored, ...withoutImporters } = lock;
    const outcome = LockMismatchRule.run(
      RuleContextOf.make({ manifests: [manifest], lock: withoutImporters }),
    );
    expect(outcome.findings.map((finding) => finding.subject)).toEqual(['changed', 'missing']);
  });

  it('yarn: a dependency on a workspace package without an entry in yarn.lock is consistent', () => {
    const lock = RuleContextOf.lock([], { kind: 'yarn', path: 'yarn.lock', selectors: new Set() });
    const { importers: _ignored, ...withoutImporters } = lock;
    const outcome = LockMismatchRule.run(
      RuleContextOf.make({
        manifests: [
          RuleContextOf.manifest({ name: 'root', dependencies: { b: '1.0.0', other: '1.0.0' } }),
          RuleContextOf.manifest({ name: 'b', version: '1.0.0' }, 'packages/b'),
        ],
        lock: withoutImporters,
      }),
    );
    expect(outcome.findings.map((finding) => finding.subject)).toEqual(['other']);
  });

  it('config dependencies of pnpm-workspace.yaml and of the lockfile: the same names and versions', () => {
    const run = (workspace: string, locked: Record<string, { specifier: string }>): string[] =>
      LockMismatchRule.run(
        RuleContextOf.make({
          pnpmWorkspace: PnpmWorkspace.parse(workspace),
          lock: RuleContextOf.lock([], { configDependencies: locked }),
        }),
      ).findings.map((finding) => `${finding.subject}|${finding.path}|${finding.reason.slice(0, 18)}`);
    const workspace =
      "configDependencies:\n  same: '1.0.0+sha512-a'\n  bumped: '2.0.0+sha512-b'\n  absent: '1.0.0+sha512-c'\n";
    expect(
      run(workspace, {
        same: { specifier: '1.0.0' },
        bumped: { specifier: '1.0.0' },
        extra: { specifier: '1.0.0' },
      }),
    ).toEqual([
      'bumped|pnpm-workspace.yaml|config dependency ',
      'absent|pnpm-workspace.yaml|configDependencies',
      'extra|pnpm-lock.yaml|config dependency ',
    ]);
    expect(run("configDependencies:\n  same: '1.0.0+sha512-a'\n", { same: { specifier: '1.0.0' } })).toEqual(
      [],
    );
  });

  describe('yarn 2+', () => {
    const berry = (
      dependencies: Record<string, string>,
      devDependencies: Record<string, string>,
      locked: Record<string, string>,
      extra: Record<string, unknown> = {},
      rootExtra: Record<string, unknown> = {},
    ): string[] =>
      LockMismatchRule.run(
        RuleContextOf.make({
          manifests: [RuleContextOf.manifest({ dependencies, devDependencies, ...rootExtra })],
          lock: RuleContextOf.lock([], {
            kind: 'yarn-berry',
            path: 'yarn.lock',
            directFieldsMerged: true,
            importers: {
              '.': Object.fromEntries(
                Object.entries(locked).map(([name, specifier]) => [
                  name,
                  { field: 'dependencies', specifier },
                ]),
              ),
            },
            ...extra,
          }),
        }),
      ).findings.map((finding) => `${finding.subject}|${finding.reason.slice(0, 18)}`);

    it('the range in descriptor form (npm:) and the field do not matter; another range is a violation', () => {
      expect(
        berry(
          { a: '^1.0.0' },
          { b: '1.0.0', c: 'workspace:*' },
          { a: 'npm:^1.0.0', b: '1.0.0', c: 'workspace:*' },
        ),
      ).toEqual([]);
      expect(berry({ a: '^1.0.0' }, {}, { a: 'npm:^2.0.0' })).toEqual(['a|specifier differs:']);
      expect(berry({ a: 'file:./x' }, {}, { a: 'npm:file:./x' })).toEqual(['a|specifier differs:']);
    });

    it('a dangling direct dependency that the root resolutions replace with a descriptor from the lockfile is consistent', () => {
      const dangling = [{ importer: '.', name: 'w', version: '^3.8.2' }];
      const patch = 'patch:w@npm%3A3.8.2#./.yarn/patches/w.patch';
      const selectors = new Set([`w@${patch}`]);
      expect(
        berry(
          { w: '^3.8.2' },
          {},
          { w: '^3.8.2' },
          { dangling, selectors },
          { resolutions: { 'w@^3.8.2': patch } },
        ),
      ).toEqual([]);
      expect(
        berry({ w: '^3.8.2' }, {}, { w: '^3.8.2' }, { dangling, selectors }, { resolutions: { w: patch } }),
      ).toEqual([]);
      expect(berry({ w: '^3.8.2' }, {}, { w: '^3.8.2' }, { dangling, selectors }, {})).toEqual([
        'w|project .: a direc',
      ]);
      expect(
        berry(
          { w: '^3.8.2' },
          {},
          { w: '^3.8.2' },
          { dangling, selectors },
          { resolutions: { w: 'patch:w@npm%3A9.9.9#x' } },
        ),
      ).toEqual(['w|project .: a direc']);
      expect(
        berry(
          { w: '^3.8.2' },
          {},
          { w: '^3.8.2' },
          { dangling, selectors, kind: 'npm' },
          { resolutions: { w: patch } },
        ),
      ).toEqual(['w|project .: a direc']);
    });
  });

  /**
   * pnpm 9.5+: the catalog range is written in the lockfile (`catalogs.<name>.<package>.specifier`),
   * and the project refers to it with `catalog:`. The catalog changed in pnpm-workspace.yaml without
   * a reinstall: `pnpm install --frozen-lockfile` refuses
   * (ERR_PNPM_LOCKFILE_CONFIG_MISMATCH), while comparing `catalog:` with `catalog:` was green.
   * The lockfile is the output of pnpm 12.21.0.
   */
  describe('pnpm catalogs against the lockfile catalogs', () => {
    const dir = join(TempDir.FIXTURES, 'pnpm-catalog');
    const lock = ParsePnpmLock.parse(readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8'), 'pnpm-lock.yaml');
    const project = RuleContextOf.manifest(
      JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>,
    );
    const run = (workspace: string): string[] =>
      LockMismatchRule.run(
        RuleContextOf.make({
          manifests: [project],
          lock,
          catalogs: {
            settings: PnpmWorkspace.settings(PnpmWorkspace.parse(workspace)),
            file: 'pnpm-workspace.yaml',
          },
        }),
      ).findings.map((finding) => `${finding.subject}|${finding.reason}`);

    it('the lockfile recorded the catalog ranges', () => {
      expect(lock.catalogs).toEqual({
        default: { 'is-number': { specifier: '7.0.0', line: expect.any(Number) } },
        tools: { ms: { specifier: '2.1.3', line: expect.any(Number) } },
      });
    });

    it('the catalogs match: no findings', () => {
      expect(run(readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8'))).toEqual([]);
    });

    it('a catalog range changed without a reinstall: a violation for each (catalog and catalogs.<name>)', () => {
      expect(
        run('packages:\n  - .\ncatalog:\n  is-number: 7.0.1\ncatalogs:\n  tools:\n    ms: ^2.1.3\n'),
      ).toEqual([
        'is-number|catalog pnpm-workspace.yaml catalog: "7.0.1", in pnpm-lock.yaml catalogs.default "7.0.0": the lockfile is stale',
        'ms|catalog pnpm-workspace.yaml catalogs.tools: "^2.1.3", in pnpm-lock.yaml catalogs.tools "2.1.3": the lockfile is stale',
      ]);
    });

    it('no catalog entry in the lockfile is a violation', () => {
      const bare = { ...lock, catalogs: {} };
      expect(
        LockMismatchRule.run(
          RuleContextOf.make({
            manifests: [project],
            lock: bare,
            catalogs: {
              settings: PnpmWorkspace.settings(
                PnpmWorkspace.parse(readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8')),
              ),
              file: 'pnpm-workspace.yaml',
            },
          }),
        ).findings.map((finding) => finding.subject),
      ).toEqual(['is-number', 'ms']);
    });
  });
});
