import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { TempDir } from '../testing/temp-dir';
import type { CheckReport } from '../types/check-report.type';
import type { DepsGuardConfig } from '../types/deps-guard-config.type';
import type { PackageMetadata } from '../types/package-metadata.type';
import { RunCheck } from './run-check';

/**
 * The latest manager versions (17.11.2026): lockfiles written by the real npm
 * 12.2.2, yarn 1.22.22 and pnpm 12.21.0 from the npm registry (fixtures/latest). pnpm has
 * `packageManager: pnpm@12.21.0` (a lockfile with the environment document: pnpm
 * itself and 15 of its builds) and `es5-ext` with postinstall; the metadata is a download
 * from the registry (`deps-guard metadata`); for npm and yarn the metadata is set in the spec
 * (old dates, no scripts). pnpm decisions are a measurement on pnpm 12.21.0
 * (`pnpm permissions`, a postinstall marker).
 */
const NOW = new Date('2026-11-17T00:00:00Z');
const NPMJS = 'https://registry.npmjs.org/';
const LATEST = join(TempDir.FIXTURES, 'latest');
const SMALL: Record<string, PackageMetadata> = {
  'is-number': {
    time: { '7.0.0': '2018-07-04T15:08:58.238Z' },
    versions: { '7.0.0': { hasInstallScript: false } },
  },
  ms: { time: { '2.1.3': '2020-12-08T13:54:35.223Z' }, versions: { '2.1.3': { hasInstallScript: false } } },
};

describe('RunCheck: the latest manager versions', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      TempDir.remove(dir);
    }
  });

  const project = (fixture: string, files: Record<string, string> = {}): string => {
    const dir = TempDir.create();
    dirs.push(dir);
    TempDir.copyFixture(join('latest', fixture), dir);
    TempDir.write(dir, {
      'base.json': JSON.stringify({ dependencies: ['is-number', 'ms', 'es5-ext'] }),
      ...files,
    });
    return dir;
  };

  const config = (extra: DepsGuardConfig = {}): DepsGuardConfig => ({
    newDependencies: { baseline: { file: 'base.json' } },
    sources: { registries: [NPMJS, 'https://registry.yarnpkg.com/'], defaultRegistry: NPMJS },
    floatingRanges: { fields: [] },
    freshness: { minAgeDays: 1 },
    ...extra,
  });

  const lines = (report: CheckReport): string[] =>
    report.findings.map((finding) => `${finding.rule}|${finding.verdict}|${finding.subject}|${finding.path}`);

  it('npm 12.2.2 (lockfile v3): all rules read it, forbidding scripts is not confirmed, the only finding', () => {
    const report = RunCheck.run({ root: project('npm-12.2.2'), config: config(), metadata: SMALL, now: NOW });
    expect(lines(report)).toEqual(['install-script|unverified|installScripts.othersBlockedBy|package.json']);
    expect(report.rules.find((rule) => rule.rule === 'source')?.checked).toBe(2);
    expect(report.rules.find((rule) => rule.rule === 'lock-mismatch')?.checked).toBe(2);
  });

  it('yarn 1.22.22: all rules read it; ignore-scripts in .yarnrc is clean', () => {
    const report = RunCheck.run({
      root: project('yarn-1.22.22', { '.yarnrc': 'ignore-scripts true\n' }),
      config: config(),
      metadata: SMALL,
      now: NOW,
    });
    expect(lines(report)).toEqual([]);
    expect(report.rules.find((rule) => rule.rule === 'source')?.checked).toBe(2);
  });

  describe('pnpm 12.21.0', () => {
    const metadata = JSON.parse(
      readFileSync(join(LATEST, 'pnpm-12.21.0', 'metadata.json'), 'utf8'),
    ) as Record<string, PackageMetadata>;
    const scripts = (workspace: string, packageManager = 'pnpm@12.21.0'): string[] => {
      const json = JSON.parse(readFileSync(join(LATEST, 'pnpm-12.21.0', 'package.json'), 'utf8'));
      const report = RunCheck.run({
        root: project('pnpm-12.21.0', {
          'pnpm-workspace.yaml': workspace,
          'package.json': JSON.stringify({ ...json, packageManager }),
        }),
        config: config(),
        metadata,
        now: NOW,
      });
      return report.findings
        .filter((finding) => finding.rule === 'install-script')
        .map((finding) => `${finding.verdict}|${finding.subject}|${finding.reason}`);
    };

    it('allowBuilds: false + permissions.build: true (pnpm: "Granted") is a decision; pnpm itself from packageManagerDependencies is not a finding', () => {
      expect(scripts(readFileSync(join(LATEST, 'pnpm-12.21.0', 'pnpm-workspace.yaml'), 'utf8'))).toEqual([]);
    });

    it('only permissions.build (true or false) is a decision, not "a script without a decision"', () => {
      expect(scripts('permissions:\n  es5-ext:\n    build: true\n')).toEqual([]);
      expect(scripts('permissions:\n  es5-ext:\n    build: false\n')).toEqual([]);
    });

    it('without a decision: a violation for es5-ext and only for it (pnpm@12.21.0 and @pnpm/exe.* are the pnpm self-install)', () => {
      expect(scripts('')).toEqual([
        'violation|es5-ext@0.10.64|install script without a decision: allowBuilds (true to allow, false to forbid) or installScripts.allow with a reason',
      ]);
    });

    it('permissions.build as a string ("true", a placeholder) is no decision', () => {
      expect(scripts('permissions:\n  es5-ext:\n    build: "true"\n')).toEqual([
        'violation|es5-ext@0.10.64|install script without a decision: allowBuilds (true to allow, false to forbid) or installScripts.allow with a reason; not read by this version: pnpm-workspace.yaml: permissions.es5-ext.build = "true" — no decision (true or false is required)',
      ]);
    });

    it('pnpm 12.10 does not read permissions (measured: "not recognized", the script did not run): a violation naming the key', () => {
      expect(scripts('permissions:\n  es5-ext:\n    build: true\n', 'pnpm@12.10.1')).toEqual([
        'violation|es5-ext@0.10.64|install script without a decision: allowBuilds (true to allow, false to forbid) or installScripts.allow with a reason; not read by this version: pnpm-workspace.yaml: permissions (pnpm 12.10 does not read it; 12.11+ is required)',
      ]);
    });
  });
});
