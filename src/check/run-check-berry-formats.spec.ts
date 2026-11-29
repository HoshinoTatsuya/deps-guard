import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { GitRepo } from '../testing/git-repo';
import { TempDir } from '../testing/temp-dir';
import type { CheckReport } from '../types/check-report.type';
import type { DepsGuardConfig } from '../types/deps-guard-config.type';
import type { PackageMetadata } from '../types/package-metadata.type';
import { RunCheck } from './run-check';

/**
 * yarn.lock of formats 8, 9 and 10: one project (npm, an alias, `catalog:`, `exec:`
 * with `built: true`, git, `patch:`, link, file, portal, an archive URL,
 * workspace, a platform package) written by the real yarn 4.13.0, 4.14.1 and
 * 4.18.1 (fixtures/yarn-berry-project/formats) with a fake registry and git on
 * 127.0.0.1. The model is a measurement on the same yarn versions by script markers:
 *
 * - 4.13.0: postinstall of both packages, `exec:` and git prepack ran;
 * - 4.14.1 and 4.18.1 without `enableScripts`: postinstall did not run, `exec:`
 *   only with `built: true`, git prepack ran (with any enableScripts
 *   and dependenciesMeta; git only from `approvedGitRepositories`).
 */
const NOW = new Date('2026-11-17T00:00:00Z');
const REGISTRY = 'http://127.0.0.1:48721/';
const REASON = 'checked by hand: the source and purpose of the package are known';
const HOOKED: PackageMetadata = {
  time: { '1.0.0': '2020-01-01T00:00:00.000Z' },
  versions: { '1.0.0': { hasInstallScript: true } },
};
const PLAIN: PackageMetadata = {
  time: { '1.0.0': '2020-01-01T00:00:00.000Z' },
  versions: { '1.0.0': { hasInstallScript: false } },
};
const METADATA = {
  'hook-a': HOOKED,
  'hook-b': HOOKED,
  'aa-lib': PLAIN,
  'bb-lib': PLAIN,
  'plat-win': PLAIN,
  tarball: PLAIN,
  localtgz: PLAIN,
};
const FORMATS = ['v8-yarn-4.13.0', 'v9-yarn-4.14.1', 'v10-yarn-4.18.1'] as const;
type Format = (typeof FORMATS)[number];

describe('RunCheck: yarn.lock of formats 8, 9, 10 (real yarn 4.13.0, 4.14.1, 4.18.1)', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      TempDir.remove(dir);
    }
  });

  const project = (format: Format, files: Record<string, string> = {}): string => {
    const dir = TempDir.create();
    dirs.push(dir);
    TempDir.copyFixture(join('yarn-berry-project', 'formats', format), dir);
    TempDir.write(dir, files);
    return dir;
  };

  const fixtureText = (format: Format, file: string): string =>
    readFileSync(join(TempDir.FIXTURES, 'yarn-berry-project', 'formats', format, file), 'utf8');

  const config = (extra: DepsGuardConfig = {}): DepsGuardConfig => ({
    sources: {
      registries: [REGISTRY],
      defaultRegistry: REGISTRY,
      allow: {
        'gen@exec:./gen.js': REASON,
        'gitprep@git://127.0.0.1:19418/gitprep': REASON,
        'local-dir@file:local-dir': REASON,
        'localtgz@file:aa.tgz': REASON,
        'portal-dir@file:portal-dir': REASON,
      },
    },
    floatingRanges: { fields: [] },
    ...extra,
  });

  const check = (dir: string, extra: DepsGuardConfig = {}): CheckReport =>
    RunCheck.run({ root: dir, config: config(extra), metadata: METADATA, now: NOW });

  const of = (report: CheckReport, rule: string): string[] =>
    report.findings
      .filter((finding) => finding.rule === rule)
      .map((finding) => `${finding.verdict}|${finding.subject}|${finding.path}`);

  it.each(FORMATS)('%s is read by all rules: not a single "not read", catalog: is not dangling', (format) => {
    const report = check(project(format));
    expect(report.findings.filter((finding) => finding.verdict === 'broken')).toEqual([]);
    expect(of(report, 'lock-mismatch')).toEqual([]);
    expect(report.rules.find((rule) => rule.rule === 'source')?.checked).toBe(13);
  });

  it("format 8 (yarn 4.13.0): everyone's scripts run; hook-a, hook-b, exec: and git without a decision, forbidding the others is not confirmed", () => {
    expect(of(check(project('v8-yarn-4.13.0')), 'install-script')).toEqual([
      'unverified|installScripts.othersBlockedBy|package.json',
      'violation|gen@1.0.0|yarn.lock',
      'violation|gitprep@1.0.0|yarn.lock',
      'violation|hook-a@1.0.0|yarn.lock',
      'violation|hook-b@1.0.0|yarn.lock',
    ]);
  });

  it.each(['v9-yarn-4.14.1', 'v10-yarn-4.18.1'] as const)(
    '%s without enableScripts: the others are forbidden by default; exec: with built: true is a decision; git prepack is a violation',
    (format) => {
      expect(of(check(project(format)), 'install-script')).toEqual(['violation|gitprep@1.0.0|yarn.lock']);
      expect(
        of(check(project(format), { installScripts: { allow: { gitprep: REASON } } }), 'install-script'),
      ).toEqual([]);
    },
  );

  it('format 10: exec: without built: true does not run (yarn refuses), not a finding; format 8 runs it', () => {
    const manifest = (format: Format): string => {
      const json = JSON.parse(fixtureText(format, 'package.json'));
      delete json.dependenciesMeta.gen;
      return JSON.stringify(json);
    };
    expect(
      of(
        check(project('v10-yarn-4.18.1', { 'package.json': manifest('v10-yarn-4.18.1') })),
        'install-script',
      ),
    ).toEqual(['violation|gitprep@1.0.0|yarn.lock']);
    expect(
      of(check(project('v8-yarn-4.13.0', { 'package.json': manifest('v8-yarn-4.13.0') })), 'install-script'),
    ).toContain('violation|gen@1.0.0|yarn.lock');
  });

  it("format 10 with enableScripts: true runs everyone's scripts: hook-a and hook-b without a decision, forbidding the others is not confirmed", () => {
    const report = check(
      project('v10-yarn-4.18.1', {
        '.yarnrc.yml': `${fixtureText('v10-yarn-4.18.1', '.yarnrc.yml')}enableScripts: true\n`,
      }),
    );
    expect(of(report, 'install-script')).toEqual([
      'unverified|installScripts.othersBlockedBy|.yarnrc.yml',
      'violation|gitprep@1.0.0|yarn.lock',
      'violation|hook-a@1.0.0|yarn.lock',
      'violation|hook-b@1.0.0|yarn.lock',
    ]);
    expect(
      report.findings.find((finding) => finding.subject === 'installScripts.othersBlockedBy')?.reason,
    ).toContain('yarn 4.14+ with enableScripts: true');
  });

  it('format 10 with enableImmutableInstalls: false: the format does not prove the yarn generation, like format 8', () => {
    const report = check(
      project('v10-yarn-4.18.1', {
        '.yarnrc.yml': `${fixtureText('v10-yarn-4.18.1', '.yarnrc.yml')}enableImmutableInstalls: false\n`,
      }),
    );
    expect(of(report, 'install-script')).toEqual([
      'unverified|installScripts.othersBlockedBy|package.json',
      'violation|gen@1.0.0|yarn.lock',
      'violation|gitprep@1.0.0|yarn.lock',
      'violation|hook-a@1.0.0|yarn.lock',
      'violation|hook-b@1.0.0|yarn.lock',
    ]);
    expect(report.findings.find((finding) => finding.subject === 'hook-a@1.0.0')?.reason).toContain(
      'enableImmutableInstalls false',
    );
  });

  it('git: enableScripts: false and built: false do not stop prepack, a violation in all formats', () => {
    for (const format of FORMATS) {
      const json = JSON.parse(fixtureText(format, 'package.json'));
      json.dependenciesMeta.gitprep = { built: false };
      const report = check(
        project(format, {
          '.yarnrc.yml': `${fixtureText(format, '.yarnrc.yml')}enableScripts: false\n`,
          'package.json': JSON.stringify(json),
        }),
      );
      expect(of(report, 'install-script')).toEqual([
        ...(format === 'v8-yarn-4.13.0' ? ['violation|gen@1.0.0|yarn.lock'] : []),
        'violation|gitprep@1.0.0|yarn.lock',
      ]);
      expect(report.findings.find((finding) => finding.subject === 'gitprep@1.0.0')?.reason).toContain(
        'prepack of a git dependency is run by yarn with any enableScripts and dependenciesMeta',
      );
    }
  });

  describe('catalog: (yarn 4.10+, the catalog in .yarnrc.yml)', () => {
    it('the range is judged by the .yarnrc.yml catalog: "^1.0.0" is floating', () => {
      const report = check(project('v10-yarn-4.18.1'), { floatingRanges: { fields: ['dependencies'] } });
      // packages/ws declares "^1.0.0" directly: floating too.
      expect(of(report, 'floating-range')).toEqual([
        'violation|bb-lib|package.json',
        'violation|bb-lib|packages/ws/package.json',
      ]);
      expect(report.findings.find((finding) => finding.rule === 'floating-range')?.reason).toBe(
        'floating range "catalog:" → catalog: "^1.0.0" (caret, dependencies): pin an exact version',
      );
    });

    it('no entry in the catalog: the specifier is not parsed and the dependency is dangling', () => {
      const yarnrc = fixtureText('v10-yarn-4.18.1', '.yarnrc.yml').replace(
        'catalog:\n  bb-lib: ^1.0.0\n',
        '',
      );
      const report = check(project('v10-yarn-4.18.1', { '.yarnrc.yml': yarnrc }), {
        floatingRanges: { fields: ['dependencies'] },
      });
      expect(of(report, 'lock-mismatch')).toEqual(['violation|bb-lib|yarn.lock']);
      expect(report.findings.find((finding) => finding.rule === 'floating-range')?.reason).toBe(
        'specifier "catalog:" → no catalog.bb-lib in .yarnrc.yml not parsed (dependencies)',
      );
    });

    it('the catalog points to a range yarn.lock does not have: dangling', () => {
      const yarnrc = fixtureText('v10-yarn-4.18.1', '.yarnrc.yml').replace(
        'bb-lib: ^1.0.0',
        'bb-lib: ^2.0.0',
      );
      expect(of(check(project('v10-yarn-4.18.1', { '.yarnrc.yml': yarnrc })), 'lock-mismatch')).toEqual([
        'violation|bb-lib|yarn.lock',
      ]);
    });

    it.each([
      ['"^1.0.0" in the base, "catalog:" now', '^1.0.0', 'catalog:'],
      ['"catalog:" in the base (the base .yarnrc.yml catalog), "^1.0.0" now', 'catalog:', '^1.0.0'],
    ])('new dependency: %s is the same package, not new', (_name, before, after) => {
      const dir = project('v10-yarn-4.18.1');
      const json = JSON.parse(fixtureText('v10-yarn-4.18.1', 'package.json'));
      // In the base bb-lib is also held by the root alias (`npm:bb-lib@1.0.0`) and packages/ws: we remove them so that
      // the package is held only by the checked entry `catalog:`/"^1.0.0".
      const { alias: _alias, ...dependencies } = json.dependencies;
      const manifest = (range: string): string =>
        JSON.stringify({ ...json, dependencies: { ...dependencies, 'bb-lib': range } });
      const ws = JSON.parse(fixtureText('v10-yarn-4.18.1', 'packages/ws/package.json'));
      delete ws.dependencies['bb-lib'];
      TempDir.write(dir, {
        'package.json': manifest(before),
        'packages/ws/package.json': JSON.stringify(ws),
      });
      GitRepo.init(dir);
      const base = GitRepo.commitAll(dir, 'base');
      TempDir.write(dir, { 'package.json': manifest(after) });
      const report = RunCheck.run({
        root: dir,
        config: config({ newDependencies: { baseline: { gitRef: base } } }),
        metadata: METADATA,
        now: NOW,
      });
      expect(report.findings.filter((finding) => finding.rule === 'new-dependency')).toEqual([]);
      expect(report.rules.find((rule) => rule.rule === 'new-dependency')?.checked).toBeGreaterThan(10);
    });
  });
});
