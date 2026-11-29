import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DepsGuard } from '../deps-guard';
import { ExitCodeOf } from '../report/exit-code-of';
import { RenderReport } from '../report/render-report';
import { GitRepo } from '../testing/git-repo';
import { TempDir } from '../testing/temp-dir';
import type { CheckReport } from '../types/check-report.type';
import type { DepsGuardConfig } from '../types/deps-guard-config.type';
import type { PackageMetadata } from '../types/package-metadata.type';
import { RunCheck } from './run-check';

/**
 * yarn 2+ (berry) projects: lockfiles and settings written by the real yarn
 * 4.0.2 (fixtures/yarn-berry-project) with a fake registry on 127.0.0.1.
 * The script model is a measurement on the same yarn: by default the scripts of
 * all packages run, `dependenciesMeta.<package>.built: false` forbids,
 * `enableScripts: false` forbids the others, and `built: true` allows even with
 * it; `exec:` always runs.
 */
const NOW = new Date('2026-11-16T00:00:00Z');
const REASON = 'checked by hand: the source and purpose of the package are known';
const REGISTRY = 'http://127.0.0.1:48721/';
const HOOKED: PackageMetadata = {
  time: { '1.0.0': '2020-01-01T00:00:00.000Z' },
  versions: { '1.0.0': { hasInstallScript: true } },
};
const FIXTURES = join(TempDir.FIXTURES, 'yarn-berry-project');

describe('RunCheck: yarn 2+', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      TempDir.remove(dir);
    }
  });

  const project = (fixture: 'scripts' | 'protocols', files: Record<string, string> = {}): string => {
    const dir = TempDir.create();
    dirs.push(dir);
    TempDir.copyFixture(join('yarn-berry-project', fixture), dir);
    TempDir.write(dir, {
      'base.json': JSON.stringify({ dependencies: ['hook-a', 'hook-b', 'aa-lib', 'ws'] }),
      ...files,
    });
    return dir;
  };

  const config = (extra: DepsGuardConfig = {}): DepsGuardConfig => ({
    newDependencies: { baseline: { file: 'base.json' } },
    sources: { registries: [REGISTRY], defaultRegistry: REGISTRY },
    floatingRanges: { fields: [] },
    ...extra,
  });

  const check = (dir: string, extra: DepsGuardConfig = {}): CheckReport =>
    RunCheck.run({
      root: dir,
      config: config(extra),
      metadata: { 'hook-a': HOOKED, 'hook-b': HOOKED },
      now: NOW,
    });

  const of = (report: CheckReport, rule: string): string[] =>
    report.findings
      .filter((finding) => finding.rule === rule)
      .map((finding) => `${finding.verdict}|${finding.subject}|${finding.path}`);

  const yarnrc = (extra: string): string =>
    `${readFileSync(join(FIXTURES, 'scripts', '.yarnrc.yml'), 'utf8')}${extra}`;

  const manifest = (extra: Record<string, unknown>): string =>
    JSON.stringify({
      ...JSON.parse(readFileSync(join(FIXTURES, 'scripts', 'package.json'), 'utf8')),
      ...extra,
    });

  it('a consistent project with a configuration forbidding scripts gives code 0: all rules read berry', () => {
    const report = check(project('scripts', { '.yarnrc.yml': yarnrc('enableScripts: false\n') }));
    expect(report.findings).toEqual([]);
    expect(report.rules.find((rule) => rule.rule === 'source')?.checked).toBe(2);
    expect(report.rules.find((rule) => rule.rule === 'lock-mismatch')?.checked).toBe(2);
    expect(ExitCodeOf.report(report)).toBe(0);
  });

  it("by default yarn runs everyone's scripts: a package with a script without a decision is a violation, forbidding the others is not verified", () => {
    const report = check(project('scripts'));
    expect(of(report, 'install-script')).toEqual([
      'unverified|installScripts.othersBlockedBy|package.json',
      'violation|hook-a@1.0.0|yarn.lock',
      'violation|hook-b@1.0.0|yarn.lock',
    ]);
    expect(report.findings.find((finding) => finding.subject === 'hook-a@1.0.0')?.reason).toContain(
      'dependenciesMeta["hook-a"].built',
    );
  });

  it('dependenciesMeta built: false is a decision; built: true with enableScripts: false is a decision', () => {
    expect(
      of(
        check(
          project('scripts', {
            'package.json': manifest({ dependenciesMeta: { 'hook-a@1.0.0': { built: false } } }),
          }),
        ),
        'install-script',
      ),
    ).toEqual(['unverified|installScripts.othersBlockedBy|package.json', 'violation|hook-b@1.0.0|yarn.lock']);
    expect(
      of(
        check(
          project('scripts', {
            '.yarnrc.yml': yarnrc('enableScripts: false\n'),
            'package.json': manifest({ dependenciesMeta: { 'hook-a': { built: true } } }),
          }),
        ),
        'install-script',
      ),
    ).toEqual([]);
  });

  it('yarn 2+ does not read ignore-scripts in .npmrc and .yarnrc: not a ban', () => {
    const report = check(
      project('scripts', { '.npmrc': 'ignore-scripts=true\n', '.yarnrc': 'ignore-scripts true\n' }),
    );
    expect(of(report, 'install-script')).toContain('violation|hook-a@1.0.0|yarn.lock');
  });

  it('checksum: a foreign cacheKey prefix and checksumBehavior: ignore are violations (yarn does not verify such an archive)', () => {
    const lock = readFileSync(join(FIXTURES, 'scripts', 'yarn.lock'), 'utf8').replace(
      'checksum: 1eb',
      'checksum: 9/1eb',
    );
    const report = check(
      project('scripts', {
        'yarn.lock': lock,
        '.yarnrc.yml': yarnrc('enableScripts: false\nchecksumBehavior: ignore\n'),
      }),
    );
    expect(of(report, 'source')).toEqual([
      'violation|checksumBehavior|.yarnrc.yml',
      'violation|hook-a@1.0.0|yarn.lock',
    ]);
    expect(report.findings.find((finding) => finding.subject === 'hook-a@1.0.0')?.reason).toContain(
      'prefix "9"',
    );
  });

  it('the install registry comes from .yarnrc.yml (outside the list is a violation); yarn 2+ does not read the .npmrc registry', () => {
    const report = check(
      project('scripts', {
        '.yarnrc.yml': 'npmRegistryServer: "https://evil.example/"\nenableScripts: false\n',
        '.npmrc': 'registry=https://other.example/\n',
      }),
    );
    expect(of(report, 'source')).toEqual(['violation|npmRegistryServer|.yarnrc.yml']);
  });

  it('package.json diverged from yarn.lock: a consistency violation; a new dependency: new-dependency', () => {
    const report = check(
      project('scripts', {
        '.yarnrc.yml': yarnrc('enableScripts: false\n'),
        'package.json': manifest({ dependencies: { 'hook-a': '1.0.1', 'hook-b': '1.0.0', fresh: '1.0.0' } }),
      }),
    );
    expect(of(report, 'lock-mismatch')).toEqual([
      'violation|hook-a|package.json',
      'violation|fresh|package.json',
    ]);
    expect(of(report, 'new-dependency')).toEqual(['violation|fresh|package.json']);
  });

  it('protocols: exec: is an unrecognised source and a script with any setting; files and portals are not a registry; workspace and consistency are clean', () => {
    const report = check(project('protocols'), {
      installScripts: { othersBlockedBy: REASON },
    });
    expect(of(report, 'install-script')).toEqual(['violation|gen@1.0.0|yarn.lock']);
    expect(of(report, 'source')).toEqual([
      'violation|gen@1.0.0|yarn.lock',
      'violation|local-dir@1.0.0|yarn.lock',
      'violation|localtgz@1.0.0|yarn.lock',
      'violation|portal-dir@0.0.0-use.local|yarn.lock',
    ]);
    expect(of(report, 'lock-mismatch')).toEqual([]);
    expect(report.findings.filter((finding) => finding.verdict === 'broken')).toEqual([]);
  });

  describe('.yarnrc.yml: yarnPath, plugins, packageExtensions relative to the base', () => {
    const toolchain = (files: Record<string, string>): { dir: string; base: string } => {
      const dir = project('scripts', {
        '.yarnrc.yml': yarnrc('enableScripts: false\nyarnPath: .yarn/releases/yarn.cjs\n'),
        '.yarn/releases/yarn.cjs': 'yarn release',
      });
      GitRepo.init(dir);
      const base = GitRepo.commitAll(dir, 'base');
      TempDir.write(dir, files);
      return { dir, base };
    };
    const newDeps = (dir: string, base: string, allow: Record<string, string> = {}): string[] =>
      RunCheck.run({
        root: dir,
        config: config({ newDependencies: { baseline: { gitRef: base }, allow } }),
        metadata: { 'hook-a': HOOKED, 'hook-b': HOOKED },
        now: NOW,
      })
        .findings.filter((finding) => finding.rule === 'new-dependency')
        .map(
          (finding) =>
            `${finding.verdict}|${finding.subject.replace(/#sha256=[0-9a-f]{64}$/, '#sha256')}|${finding.path}`,
        );

    it('the same yarnPath with the same contents is not new; replaced contents are a new dependency', () => {
      const same = toolchain({});
      expect(newDeps(same.dir, same.base)).toEqual([]);
      const changed = toolchain({ '.yarn/releases/yarn.cjs': 'replaced yarn' });
      expect(newDeps(changed.dir, changed.base)).toEqual([
        'violation|yarnPath@.yarn/releases/yarn.cjs#sha256|.yarnrc.yml',
      ]);
    });

    it('a new plugin is a violation until it is added to the allowance with a reason (the identity is the path and the hash)', () => {
      const { dir, base } = toolchain({
        '.yarnrc.yml': yarnrc(
          'enableScripts: false\nyarnPath: .yarn/releases/yarn.cjs\nplugins:\n  - .yarn/plugins/p.cjs\n',
        ),
        '.yarn/plugins/p.cjs': 'plugin',
      });
      expect(newDeps(dir, base)).toEqual(['violation|plugin@.yarn/plugins/p.cjs#sha256|.yarnrc.yml']);
      const subject = `plugin@.yarn/plugins/p.cjs#sha256=${createHash('sha256').update('plugin').digest('hex')}`;
      expect(newDeps(dir, base, { [subject]: REASON })).toEqual([]);
    });

    it('a dependency added by packageExtensions is a new dependency; one already direct in the base is not', () => {
      const { dir, base } = toolchain({
        '.yarnrc.yml': yarnrc(
          'enableScripts: false\nyarnPath: .yarn/releases/yarn.cjs\npackageExtensions:\n  "hook-a@*":\n    dependencies:\n      bb-lib: "1.0.0"\n      hook-b: "1.0.0"\n',
        ),
      });
      expect(newDeps(dir, base)).toEqual(['violation|bb-lib|.yarnrc.yml']);
    });

    it('a yarnPath file outside the repository: the rule is "not read"', () => {
      const { dir, base } = toolchain({ '.yarnrc.yml': yarnrc('yarnPath: ../yarn.cjs\n') });
      expect(newDeps(dir, base)).toEqual(['broken|rule input|.yarnrc.yml']);
    });

    it('the baseline file writes the yarnPath and plugin identities: a rewritten base does not require them', () => {
      const { dir } = toolchain({});
      TempDir.write(dir, { 'base.json': DepsGuard.renderBaseline(dir) });
      expect(JSON.parse(readFileSync(join(dir, 'base.json'), 'utf8')).dependencies).toEqual([
        'hook-a',
        'hook-b',
        expect.stringMatching(/^yarnPath@\.yarn\/releases\/yarn\.cjs#sha256=[0-9a-f]{64}$/),
      ]);
      expect(check(dir).findings.filter((finding) => finding.rule === 'new-dependency')).toEqual([]);
    });
  });

  it('YARN_* variables in the gate environment give a warning with the names (without values), the code does not change', () => {
    const dir = project('scripts', { '.yarnrc.yml': yarnrc('enableScripts: false\n') });
    const report = RunCheck.run({
      root: dir,
      config: config(),
      metadata: { 'hook-a': HOOKED, 'hook-b': HOOKED },
      now: NOW,
      env: { YARN_ENABLE_SCRIPTS: '1', yarn_npm_auth_token: 'npm_SECRET_VALUE', PATH: '/bin' },
    });
    expect(report.warnings).toEqual([expect.stringContaining('YARN_ENABLE_SCRIPTS, yarn_npm_auth_token')]);
    expect(ExitCodeOf.report(report)).toBe(0);
    const text = RenderReport.render('text', report);
    expect(text).toContain('WARNING: the gate environment sets YARN_ENABLE_SCRIPTS');
    for (const format of ['text', 'json', 'sarif', 'junit'] as const) {
      expect(RenderReport.render(format, report)).not.toContain('npm_SECRET_VALUE');
    }
    expect(
      JSON.parse(RenderReport.render('sarif', report)).runs[0].invocations[0].toolExecutionNotifications,
    ).toHaveLength(1);
    expect(
      RunCheck.run({
        root: dir,
        config: config(),
        metadata: { 'hook-a': HOOKED, 'hook-b': HOOKED },
        now: NOW,
        env: { PATH: '/bin' },
      }).warnings,
    ).toBeUndefined();
  });
});
