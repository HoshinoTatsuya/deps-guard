import { GitShow } from '../project/git-show';
import { PnpmWorkspace } from '../project/pnpm-workspace';
import { GitRepo } from '../testing/git-repo';
import { RuleContextOf } from '../testing/rule-context-of';
import { TempDir } from '../testing/temp-dir';
import { NewDependencyRule } from './new-dependency.rule';

const REASON = 'needed to parse dates in reports, replaces hand-written code';

describe('NewDependencyRule', () => {
  let dir: string;

  beforeEach(() => {
    dir = TempDir.create();
  });

  afterEach(() => {
    TempDir.remove(dir);
  });

  it('baseline file: a new one without an allowance is a violation, with an allowance it is not; an allowance for a removed one is stale; a short reason is not an allowance', () => {
    TempDir.write(dir, { 'deps-guard.baseline.json': JSON.stringify({ dependencies: ['a'] }) });
    const context = RuleContextOf.make({
      root: dir,
      config: {
        newDependencies: {
          baseline: { file: 'deps-guard.baseline.json' },
          allow: { c: REASON, gone: REASON, d: 'needed' },
        },
      },
      manifests: [
        RuleContextOf.manifest({
          dependencies: { a: '1.0.0', b: '1.0.0' },
          devDependencies: { c: '1.0.0', d: '1.0.0' },
        }),
      ],
    });
    const outcome = NewDependencyRule.run(context);
    expect(
      outcome.findings.map((finding) => [finding.verdict, finding.subject, finding.path, finding.line]),
    ).toEqual([
      ['violation', 'b', 'package.json', 4],
      ['violation', 'd', 'package.json', 8],
      ['stale', 'newDependencies.allow["gone"]', 'deps-guard.json', undefined],
      ['violation', 'newDependencies.allow["d"]', 'deps-guard.json', undefined],
    ]);
    expect(outcome.checked).toBe(4);
  });

  it('git revision: the base from a commit, a new workspace project: all its dependencies are new', () => {
    GitRepo.init(dir);
    TempDir.write(dir, { 'package.json': JSON.stringify({ dependencies: { a: '1.0.0' } }) });
    const base = GitRepo.commitAll(dir, 'base');
    const context = RuleContextOf.make({
      root: dir,
      config: { newDependencies: { baseline: { gitRef: 'not-used' } } },
      baseRef: base,
      gitShow: GitShow.reader(dir),
      gitList: GitShow.lister(dir),
      manifests: [
        RuleContextOf.manifest({ dependencies: { a: '1.0.0', b: '2.0.0' } }),
        RuleContextOf.manifest({ dependencies: { a: '1.0.0', x: '3.0.0' } }, 'packages/x'),
      ],
    });
    const outcome = NewDependencyRule.run(context);
    expect(outcome.findings.map((finding) => [finding.verdict, finding.subject, finding.path])).toEqual([
      ['violation', 'b', 'package.json'],
      ['violation', 'x', 'packages/x/package.json'],
    ]);
  });

  it('a dependency moved between workspace projects does not count as new', () => {
    GitRepo.init(dir);
    TempDir.write(dir, { 'package.json': JSON.stringify({ dependencies: { moved: '1.0.0' } }) });
    const base = GitRepo.commitAll(dir, 'base');
    const outcome = NewDependencyRule.run(
      RuleContextOf.make({
        root: dir,
        baseRef: base,
        gitShow: GitShow.reader(dir),
        gitList: GitShow.lister(dir),
        manifests: [
          RuleContextOf.manifest({}),
          RuleContextOf.manifest({ dependencies: { moved: '1.0.0' } }, 'packages/y'),
        ],
      }),
    );
    expect(outcome.findings).toEqual([]);
  });

  it('npm: alias: the new one is the target, not the key; the base alias counts as the target', () => {
    TempDir.write(dir, {
      'deps-guard.baseline.json': JSON.stringify({ dependencies: ['aa-lib', 'lodash'] }),
    });
    const outcome = NewDependencyRule.run(
      RuleContextOf.make({
        root: dir,
        config: { newDependencies: { baseline: { file: 'deps-guard.baseline.json' } } },
        manifests: [
          RuleContextOf.manifest({
            dependencies: { 'aa-lib': 'npm:bb-lib@1.0.0', 'my-lodash': 'npm:lodash@4.17.21' },
          }),
        ],
      }),
    );
    expect(outcome.findings.map((finding) => [finding.subject, finding.reason])).toEqual([
      ['bb-lib', expect.stringContaining('aa-lib → npm:bb-lib@1.0.0')],
    ]);
    GitRepo.init(dir);
    TempDir.write(dir, { 'package.json': JSON.stringify({ dependencies: { old: 'npm:bb-lib@1.0.0' } }) });
    const base = GitRepo.commitAll(dir, 'base');
    const fromGit = NewDependencyRule.run(
      RuleContextOf.make({
        root: dir,
        baseRef: base,
        gitShow: GitShow.reader(dir),
        gitList: GitShow.lister(dir),
        manifests: [
          RuleContextOf.manifest({ dependencies: { renamed: 'npm:bb-lib@1.0.0', fresh: '1.0.0' } }),
        ],
      }),
    );
    expect(fromGit.findings.map((finding) => finding.subject)).toEqual(['fresh']);
  });

  it('pnpm config dependencies: a new one is a violation with the place in pnpm-workspace.yaml; from the base, not', () => {
    GitRepo.init(dir);
    TempDir.write(dir, {
      'package.json': '{}',
      'pnpm-workspace.yaml': "configDependencies:\n  kept: '1.0.0+sha512-a'\n",
    });
    const base = GitRepo.commitAll(dir, 'base');
    const workspace = PnpmWorkspace.parse(
      "allowBuilds: {}\nconfigDependencies:\n  kept: '1.0.0+sha512-a'\n  added: '2.0.0+sha512-b'\n",
    );
    const outcome = NewDependencyRule.run(
      RuleContextOf.make({
        root: dir,
        baseRef: base,
        gitShow: GitShow.reader(dir),
        gitList: GitShow.lister(dir),
        pnpmWorkspace: workspace,
      }),
    );
    expect(outcome.findings.map((finding) => [finding.subject, finding.path, finding.line])).toEqual([
      ['added', 'pnpm-workspace.yaml', 4],
    ]);
    expect(outcome.checked).toBe(2);
    const npm = NewDependencyRule.run(
      RuleContextOf.make({
        root: dir,
        baseRef: base,
        gitShow: GitShow.reader(dir),
        gitList: GitShow.lister(dir),
        pnpmWorkspace: workspace,
        lock: RuleContextOf.lock([], { kind: 'npm', path: 'package-lock.json' }),
      }),
    );
    expect(npm.findings).toEqual([]);
  });

  it('the base is the projects of the base lockfile and its workspace patterns, not the paths of the current package.json files', () => {
    GitRepo.init(dir);
    TempDir.write(dir, {
      'package.json': JSON.stringify({ workspaces: ['libs/*'] }),
      'libs/gone/package.json': JSON.stringify({ dependencies: { fromGlob: '1.0.0' } }),
      // A project of the npm lockfile is a directory under the workspaces patterns of its root entry
      // (here they diverged from package.json: the lock was written with the previous patterns).
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: { '': { workspaces: ['tools/*'] }, 'tools/x': {} },
      }),
      'tools/x/package.json': JSON.stringify({ dependencies: { fromLock: '1.0.0' } }),
    });
    const base = GitRepo.commitAll(dir, 'base');
    const outcome = NewDependencyRule.run(
      RuleContextOf.make({
        root: dir,
        baseRef: base,
        gitShow: GitShow.reader(dir),
        gitList: GitShow.lister(dir),
        lock: RuleContextOf.lock([], { kind: 'npm', path: 'package-lock.json' }),
        manifests: [
          RuleContextOf.manifest({ dependencies: { fromGlob: '1.0.0', fromLock: '1.0.0', fresh: '1.0.0' } }),
        ],
      }),
    );
    expect(outcome.findings.map((finding) => finding.subject)).toEqual(['fresh']);
  });

  it('a nonexistent revision is not read; no base is not verified (not green)', () => {
    GitRepo.init(dir);
    TempDir.write(dir, { 'package.json': '{}' });
    GitRepo.commitAll(dir, 'base');
    const broken = NewDependencyRule.run(
      RuleContextOf.make({ root: dir, baseRef: 'origin/no-such', gitShow: GitShow.reader(dir) }),
    );
    expect(broken.findings.map((finding) => [finding.verdict, finding.reason])).toEqual([
      ['broken', expect.stringContaining('not found')],
    ]);
    const none = NewDependencyRule.run(
      RuleContextOf.make({ manifests: [RuleContextOf.manifest({ dependencies: { a: '1' } })] }),
    );
    expect(none.findings.map((finding) => finding.verdict)).toEqual(['unverified']);
  });

  it('a broken baseline file is not read', () => {
    TempDir.write(dir, { 'base.json': '{"dependencies": "a"}' });
    const outcome = NewDependencyRule.run(
      RuleContextOf.make({ root: dir, config: { newDependencies: { baseline: { file: 'base.json' } } } }),
    );
    expect(outcome.findings.map((finding) => finding.verdict)).toEqual(['broken']);
  });

  describe('a source change under an old key is a new dependency `name@source`', () => {
    const run = (dependencies: Record<string, string>, allow: Record<string, string> = {}) => {
      TempDir.write(dir, {
        'deps-guard.baseline.json': JSON.stringify({
          dependencies: ['aa-lib', 'gitdep@git+https://git.example/u/gitdep.git', 'local@file:vendor/local'],
        }),
      });
      return NewDependencyRule.run(
        RuleContextOf.make({
          root: dir,
          config: { newDependencies: { baseline: { file: 'deps-guard.baseline.json' }, allow } },
          manifests: [RuleContextOf.manifest({ dependencies })],
        }),
      ).findings.map((finding) => [finding.verdict, finding.subject]);
    };

    it.each([
      ['registry → an archive of another package by URL', 'http://127.0.0.1:48701/bb-lib/-/bb-lib-1.0.0.tgz'],
      ['registry → git', 'git+https://evil.example/u/aa-lib.git#0123456789abcdef0123456789abcdef01234567'],
      ['registry → a GitHub shorthand', 'evil/aa-lib'],
      ['registry → git@host:', 'git@evil.example:u/aa-lib.git'],
      ['registry → a directory', 'file:./evil'],
      ['registry → a path', '../evil'],
      ['registry → an alias in uppercase', 'NPM:bb-lib@1.0.0'],
    ])('%s', (_name, specifier) => {
      const findings = run({ 'aa-lib': specifier });
      expect(findings).toHaveLength(1);
      expect(findings[0]?.[0]).toBe('violation');
      expect(findings[0]?.[1]).not.toBe('aa-lib');
    });

    it('legitimate twins: a registry range, a git commit change, the same directory in another form are not new', () => {
      expect(
        run({
          'aa-lib': '^1.0.0',
          gitdep: 'git+https://git.example/u/gitdep.git#fedcba9876543210fedcba9876543210fedcba98',
          local: 'file:vendor/./local',
        }),
      ).toEqual([]);
    });

    it('the identity and the allowance are `name@source`: an allowance by the name alone does not let a source change through', () => {
      const url = 'http://127.0.0.1:48701/bb-lib/-/bb-lib-1.0.0.tgz';
      expect(run({ 'aa-lib': url })).toEqual([['violation', `aa-lib@${url}`]]);
      expect(run({ 'aa-lib': url }, { [`aa-lib@${url}`]: REASON })).toEqual([]);
      expect(run({ 'aa-lib': url }, { 'aa-lib': REASON })).toEqual([
        ['violation', `aa-lib@${url}`],
        ['stale', 'newDependencies.allow["aa-lib"]'],
      ]);
      expect(run({ gitdep: 'git+https://other.example/u/gitdep.git' })).toEqual([
        ['violation', 'gitdep@git+https://other.example/u/gitdep.git'],
      ]);
      expect(run({ 'aa-lib': 'evil/aa-lib#main' })).toEqual([['violation', 'aa-lib@github:evil/aa-lib']]);
    });
  });
});
