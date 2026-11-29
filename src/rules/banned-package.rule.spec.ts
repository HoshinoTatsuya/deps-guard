import { RuleContextOf } from '../testing/rule-context-of';
import type { LockedPackage } from '../types/locked-package.type';
import type { Lockfile } from '../types/lockfile.type';
import { BannedPackageRule } from './banned-package.rule';

const REASON = 'replaced by another library, going back is forbidden by a project decision';
const BANNED = [{ name: 'old-orm', reason: REASON }];

const pkg = (name: string, version: string, dependencies: string[] = [], line?: number): LockedPackage =>
  RuleContextOf.pkg(name, version, undefined, {
    ...(dependencies.length === 0 ? {} : { dependencies }),
    ...(line === undefined ? {} : { line }),
  });

const run = (lock: Lockfile, banned = BANNED, manifests = [RuleContextOf.manifest({})]) =>
  BannedPackageRule.run(RuleContextOf.make({ config: { bannedPackages: banned }, lock, manifests }));

describe('BannedPackageRule', () => {
  it('a banned package transitively is a violation with a chain from a direct dependency; an allowed tree is clean', () => {
    const packages = [
      pkg('kit', '1.0.0', ['orm-adapter@1.0.0']),
      pkg('orm-adapter', '1.0.0', ['old-orm@1.0.0']),
      pkg('old-orm', '1.0.0', [], 42),
    ];
    const lock = RuleContextOf.lock(packages, {
      importers: { '.': { kit: { field: 'devDependencies', specifier: '^1.0.0', target: 'kit@1.0.0' } } },
    });
    expect(run(lock)).toEqual({
      findings: [
        {
          rule: 'banned-package',
          verdict: 'violation',
          path: 'pnpm-lock.yaml',
          line: 42,
          subject: 'old-orm@1.0.0',
          reason: `banned package in the tree (${REASON}); chains: package.json devDependencies.kit: kit@1.0.0 → orm-adapter@1.0.0 → old-orm@1.0.0`,
        },
      ],
      checked: 3,
    });
    const clean = RuleContextOf.lock([pkg('kit', '1.0.0')], {
      importers: { '.': { kit: { field: 'dependencies', specifier: '^1.0.0', target: 'kit@1.0.0' } } },
    });
    expect(run(clean)).toEqual({ findings: [], checked: 1 });
  });

  it('an empty list and a list without a key ban nothing, even if the package is in the tree', () => {
    const lock = RuleContextOf.lock([pkg('old-orm', '1.0.0')]);
    expect(run(lock, [])).toEqual({ findings: [], checked: 0 });
    expect(BannedPackageRule.run(RuleContextOf.make({ lock }))).toEqual({ findings: [], checked: 0 });
  });

  it('the real name is judged: an alias to a banned package is a violation, an alias named like the banned one pointing elsewhere is not', () => {
    const aliased = RuleContextOf.lock([pkg('old-orm', '1.0.0')], {
      importers: {
        '.': { db: { field: 'dependencies', specifier: 'npm:old-orm@^1.0.0', target: 'old-orm@1.0.0' } },
      },
    });
    expect(run(aliased).findings.map((finding) => finding.reason)).toEqual([
      `banned package in the tree (${REASON}); chains: package.json dependencies.db: old-orm@1.0.0`,
    ]);
    const disguised = RuleContextOf.lock([pkg('new-orm', '2.0.0')], {
      importers: {
        '.': {
          'old-orm': { field: 'dependencies', specifier: 'npm:new-orm@^2.0.0', target: 'new-orm@2.0.0' },
        },
      },
    });
    expect(run(disguised)).toEqual({ findings: [], checked: 1 });
  });

  it('each version is its own finding; chains from EACH direct dependency, the shortest first, beyond five as a number', () => {
    const directs = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'];
    const packages = [
      ...directs.map((name) => pkg(name, '1.0.0', ['mid@1.0.0'])),
      pkg('mid', '1.0.0', ['old-orm@1.0.0']),
      pkg('old-orm', '1.0.0'),
      pkg('old-orm', '2.0.0'),
    ];
    const lock = RuleContextOf.lock(packages, {
      importers: {
        '.': {
          ...Object.fromEntries(
            directs.map((name) => [
              name,
              { field: 'dependencies', specifier: '1.0.0', target: `${name}@1.0.0` },
            ]),
          ),
          'old-orm': { field: 'dependencies', specifier: '2.0.0', target: 'old-orm@2.0.0' },
        },
        'packages/app': { mid: { field: 'dependencies', specifier: '1.0.0', target: 'mid@1.0.0' } },
      },
    });
    const findings = run(lock).findings;
    expect(findings.map((finding) => [finding.subject, finding.reason])).toEqual([
      [
        'old-orm@1.0.0',
        `banned package in the tree (${REASON}); chains: packages/app/package.json dependencies.mid: mid@1.0.0 → old-orm@1.0.0; package.json dependencies.a1: a1@1.0.0 → mid@1.0.0 → old-orm@1.0.0; package.json dependencies.a2: a2@1.0.0 → mid@1.0.0 → old-orm@1.0.0; package.json dependencies.a3: a3@1.0.0 → mid@1.0.0 → old-orm@1.0.0; package.json dependencies.a4: a4@1.0.0 → mid@1.0.0 → old-orm@1.0.0; and 2 more`,
      ],
      [
        'old-orm@2.0.0',
        `banned package in the tree (${REASON}); chains: package.json dependencies.old-orm: old-orm@2.0.0`,
      ],
    ]);
  });

  it('a package without an owner (no direct dependency leads to it) is still a violation, with an explanation', () => {
    const lock = RuleContextOf.lock([pkg('old-orm', '1.0.0')]);
    expect(run(lock).findings.map((finding) => [finding.verdict, finding.reason])).toEqual([
      [
        'violation',
        `banned package in the tree (${REASON}); no direct dependency leads to it by the lockfile entries: an entry without an owner, the package is installed anyway`,
      ],
    ]);
  });

  it('a cycle in the tree does not loop the chain search', () => {
    const lock = RuleContextOf.lock(
      [
        pkg('a', '1.0.0', ['b@1.0.0']),
        pkg('b', '1.0.0', ['a@1.0.0', 'old-orm@1.0.0']),
        pkg('old-orm', '1.0.0'),
      ],
      { importers: { '.': { a: { field: 'dependencies', specifier: '1.0.0', target: 'a@1.0.0' } } } },
    );
    expect(run(lock).findings.map((finding) => finding.reason)).toEqual([
      `banned package in the tree (${REASON}); chains: package.json dependencies.a: a@1.0.0 → b@1.0.0 → old-orm@1.0.0`,
    ]);
  });

  it('yarn 1 (no direct dependencies in the lockfile): the starts are the package.json of the projects by the entry selector', () => {
    const lock: Lockfile = {
      kind: 'yarn',
      path: 'yarn.lock',
      packages: [
        { ...pkg('kit', '1.0.0', ['old-orm@^1.0.0']), key: 'kit@^1.0.0, kit@^1.0.1' },
        { ...pkg('old-orm', '1.0.0'), key: 'old-orm@^1.0.0' },
      ],
    };
    const manifests = [RuleContextOf.manifest({ dependencies: { kit: '^1.0.1' } })];
    expect(run(lock, BANNED, manifests).findings.map((finding) => finding.reason)).toEqual([
      `banned package in the tree (${REASON}); chains: package.json dependencies.kit: kit@1.0.0 → old-orm@1.0.0`,
    ]);
  });

  it('yarn 2+ (the direct dependency fields are merged): the chain field comes from the project package.json', () => {
    const lock = RuleContextOf.lock([pkg('old-orm', '1.0.0')], {
      kind: 'yarn-berry',
      directFieldsMerged: true,
      importers: {
        '.': { 'old-orm': { field: 'dependencies', specifier: 'npm:^1.0.0', target: 'old-orm@1.0.0' } },
      },
    });
    const manifests = [RuleContextOf.manifest({ devDependencies: { 'old-orm': '^1.0.0' } })];
    expect(run(lock, BANNED, manifests).findings.map((finding) => finding.reason)).toEqual([
      `banned package in the tree (${REASON}); chains: package.json devDependencies.old-orm: old-orm@1.0.0`,
    ]);
  });

  it('a pnpm config dependency is a chain start too', () => {
    const lock = RuleContextOf.lock([pkg('old-orm', '1.0.0')], {
      configDependencies: { 'old-orm': { specifier: '1.0.0', version: '1.0.0', target: 'old-orm@1.0.0' } },
    });
    expect(run(lock).findings.map((finding) => finding.reason)).toEqual([
      `banned package in the tree (${REASON}); chains: package.json configDependencies.old-orm: old-orm@1.0.0`,
    ]);
  });
});
