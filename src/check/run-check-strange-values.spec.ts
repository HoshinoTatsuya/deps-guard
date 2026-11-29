import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Cli } from '../cli/cli';
import { DepsGuard } from '../deps-guard';
import { GreenProject } from '../testing/green-project';
import { TempDir } from '../testing/temp-dir';
import type { CheckReport } from '../types/check-report.type';
import type { DepsGuardConfig } from '../types/deps-guard-config.type';

/**
 * An input value whose `String()` throws: a YAML mapping (from the
 * parser it has no prototype), a JSON object with its own `toString` field
 * (`{"toString": 1}` is not a function, `valueOf` returns an object), an object without a
 * prototype from the caller. The branch that handles such an input must give
 * a clear refusal with a text, not a TypeError instead of it: by contract `check`
 * does not throw on an unread input, and a rule does not lose its finding.
 */
describe('RunCheck: a "strange" input value gives a clear refusal, not a TypeError', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      TempDir.remove(dir);
    }
  });

  const green = (): string => {
    const dir = GreenProject.create();
    dirs.push(dir);
    return dir;
  };

  const edit = (dir: string, file: string, change: (text: string) => string): void => {
    const path = join(dir, file);
    const before = readFileSync(path, 'utf8');
    const after = change(before);
    expect(after).not.toBe(before);
    writeFileSync(path, after);
  };

  const input = (report: CheckReport): string[] =>
    report.findings.filter((finding) => finding.rule === 'input').map((finding) => finding.reason);

  it('pnpm-lock.yaml: lockfileVersion is a mapping', () => {
    const dir = green();
    edit(dir, 'pnpm-lock.yaml', (text) => text.replace("lockfileVersion: '9.0'", 'lockfileVersion:\n  a: b'));
    const report = DepsGuard.check({ root: dir, now: GreenProject.NOW });
    expect(input(report)).toEqual([
      'pnpm-lock.yaml:2: lockfileVersion "[object Object]" is not supported (6.x and 9.x are supported)',
    ]);
  });

  it('pnpm-lock.yaml: resolution.type is a mapping', () => {
    const dir = green();
    edit(dir, 'pnpm-lock.yaml', (text) =>
      text.replace(
        /(\n {2}'@pnpm\/exe\.android-arm64@12\.4\.1':\n) {4}resolution: \{[^\n]*\}/,
        '$1    resolution:\n      type:\n        a: b',
      ),
    );
    const report = DepsGuard.check({ root: dir, now: GreenProject.NOW });
    expect(report.findings.map((finding) => finding.reason).join('\n')).toContain('type: [object Object]');
    expect(report.findings.map((finding) => finding.reason).join('\n')).not.toContain('Cannot convert');
  });

  it('package-lock.json: lockfileVersion is an object with a toString field', () => {
    const dir = TempDir.create({
      'package.json': '{"name":"x"}',
      'package-lock.json': '{"lockfileVersion":{"toString":1},"packages":{}}',
      'deps-guard.json': '{}',
    });
    dirs.push(dir);
    const report = DepsGuard.check({ root: dir });
    expect(input(report)).toEqual([
      'package-lock.json: lockfileVersion [object Object] is not supported (2 and 3 are supported, npm 7+)',
    ]);
  });

  it('yarn.lock: __metadata.version is a mapping', () => {
    const dir = TempDir.create();
    dirs.push(dir);
    TempDir.copyFixture(join('yarn-berry-project', 'formats', 'v10-yarn-4.18.1'), dir);
    TempDir.write(dir, { 'deps-guard.json': '{}' });
    edit(dir, 'yarn.lock', (text) =>
      text.replace('__metadata:\n  version: 10', '__metadata:\n  version:\n    a: b'),
    );
    const report = DepsGuard.check({ root: dir });
    expect(input(report)).toEqual([
      'yarn.lock:5: __metadata.version "[object Object]" is not supported (supported: 4, 5, 6, 7, 8, 9, 10)',
    ]);
  });

  it('deps-guard.json: bannedPackages[].name is an object with a toString field', () => {
    const dir = green();
    edit(dir, 'deps-guard.json', (text) => text.replace('"name": "request"', '"name": { "toString": 1 }'));
    const report = DepsGuard.check({ root: dir, now: GreenProject.NOW });
    expect(input(report)).toEqual([
      'deps-guard.json: bannedPackages[0].name: expected a registry package name (x or @scope/x, without a version), got "[object Object]"',
    ]);
  });

  it('config parameter: bannedPackages[].name is an object without a prototype', () => {
    const dir = green();
    const config = {
      ...GreenProject.config(),
      bannedPackages: [{ name: Object.create(null), reason: GreenProject.REASON }],
    } as unknown as DepsGuardConfig;
    const report = DepsGuard.check({ root: dir, now: GreenProject.NOW, config });
    expect(input(report)).toEqual([
      'deps-guard.json: bannedPackages[0].name: expected a registry package name (x or @scope/x, without a version), got "[object Object]"',
    ]);
  });

  it('package.json: a dependency value is an object with a toString field', () => {
    const dir = green();
    edit(dir, 'package.json', (text) => {
      const json = JSON.parse(text) as { dependencies?: Record<string, unknown> };
      return JSON.stringify(
        { ...json, dependencies: { ...json.dependencies, weird: { toString: 1 } } },
        null,
        2,
      );
    });
    const report = DepsGuard.check({ root: dir, now: GreenProject.NOW });
    const reasons = report.findings.map((finding) => `${finding.rule}|${finding.subject}|${finding.reason}`);
    expect(reasons.join('\n')).not.toContain('Cannot convert');
    expect(reasons.filter((line) => line.includes('weird')).length).toBeGreaterThan(0);
  });

  it('metadata parameter: a publish date is an object without a prototype', () => {
    const dir = green();
    const metadata = GreenProject.metadata(dir);
    const [name, entry] = Object.entries(metadata)[0] as [string, (typeof metadata)[string]];
    const version = Object.keys(entry.time ?? {})[0] as string;
    const report = DepsGuard.check({
      root: dir,
      now: GreenProject.NOW,
      metadata: { ...metadata, [name]: { ...entry, time: { [version]: Object.create(null) } } },
    });
    const freshness = report.findings.filter((finding) => finding.rule === 'freshness');
    expect(freshness.map((finding) => finding.verdict)).toEqual(['unverified']);
    expect(freshness[0]?.reason).toContain(`${name}@${version} (date "[object Object]" not parsed)`);
  });

  it('.yarnrc.yml: checksumBehavior is a mapping, a source violation with a text', () => {
    const dir = TempDir.create();
    dirs.push(dir);
    TempDir.copyFixture(join('yarn-berry-project', 'formats', 'v10-yarn-4.18.1'), dir);
    TempDir.write(dir, { 'deps-guard.json': '{}' });
    edit(dir, '.yarnrc.yml', (text) => `${text}checksumBehavior:\n  a: b\n`);
    const report = DepsGuard.check({ root: dir });
    const source = report.findings.filter(
      (finding) => finding.rule === 'source' && finding.subject === 'checksumBehavior',
    );
    expect(source.map((finding) => [finding.verdict, finding.reason])).toEqual([
      [
        'violation',
        'checksumBehavior: [object Object] — yarn does not stop the install on a checksum mismatch (throw or no key is required)',
      ],
    ]);
  });
});

describe('Cli.main: a refusal with a "strange" value gives code 2 and a text, not a TypeError', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      TempDir.remove(dir);
    }
  });

  it.each([
    ['null', (): unknown => null, 'null'],
    ['without a prototype', (): unknown => Object.create(null), '[object Object]'],
    [
      'with a throwing toString',
      (): unknown => ({
        toString: () => {
          throw new Error('toString');
        },
      }),
      '[object Object]',
    ],
  ])('the output threw a value %s', async (_label, make, text) => {
    const dir = GreenProject.create();
    dirs.push(dir);
    const errors: string[] = [];
    const code = await Cli.main(['check', '--now', GreenProject.NOW.toISOString()], {
      cwd: dir,
      env: {},
      stdout: () => {
        throw make();
      },
      stderr: (line) => errors.push(line),
      clock: () => GreenProject.NOW,
    });
    expect(code).toBe(2);
    expect(errors).toEqual([`deps-guard: ${text}\n`]);
  });
});
