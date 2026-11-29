import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { GreenProject } from '../testing/green-project';
import { TempDir } from '../testing/temp-dir';
import { Cli } from './cli';

/** The CLI in process: parsing `--now` and the reference time in the report. */
describe('Cli check --now', () => {
  let dir: string;

  beforeEach(() => {
    dir = GreenProject.create();
  });

  afterEach(() => {
    TempDir.remove(dir);
  });

  const CLOCK = new Date('2026-11-16T12:00:00Z');

  const run = async (now: string): Promise<{ code: number; out: string; err: string }> => {
    let out = '';
    let err = '';
    const code = await Cli.main(['check', '--root', dir, '--now', now], {
      cwd: dir,
      env: {},
      stdout: (text) => {
        out += text;
      },
      stderr: (text) => {
        err += text;
      },
      clock: () => CLOCK,
    });
    return { code, out, err };
  };

  it.each([
    ['a number', '1'],
    ['a year', '2026'],
    ['a date without dashes', '20261115'],
    ['a nonexistent day', '2026-02-30'],
    ['a time without a zone', '2026-11-15T10:00:00'],
    ['free text', 'Nov 15 2026'],
    ['a date in the future', '9999-12-31'],
    ['more than a day ahead', '2026-11-17T12:00:01Z'],
  ])('%s ("%s") is refused, code 2', async (_name, now) => {
    const result = await run(now);
    expect(result.code).toBe(2);
    expect(result.err).toContain('--now');
    expect(result.out).toBe('');
  });

  it.each([
    ['a date', '2026-11-15', '2026-11-15T00:00:00.000Z'],
    ['a date and time in UTC', '2026-11-15T00:00:00Z', '2026-11-15T00:00:00.000Z'],
    ['with a zone offset', '2026-11-15T03:00:00+03:00', '2026-11-15T00:00:00.000Z'],
    ['up to a day ahead', '2026-11-17T12:00:00Z', '2026-11-17T12:00:00.000Z'],
  ])('%s is accepted, the reference time is printed in the report', async (_name, now, printed) => {
    const result = await run(now);
    expect(result.err).toBe('');
    expect(result.out).toContain(`reference time: ${printed}`);
  });
});

describe('Cli check: environment', () => {
  it('YARN_* from the CLI environment give a warning in the report for a yarn 2+ project', async () => {
    const dir = TempDir.create();
    try {
      TempDir.copyFixture('yarn-berry-project/scripts', dir);
      TempDir.write(dir, {
        'deps-guard.json': JSON.stringify({
          disabled: { 'new-dependency': 'checking the CLI environment, dependencies are not judged here' },
          sources: { registries: ['http://127.0.0.1:48721/'] },
        }),
      });
      let out = '';
      await Cli.main(['check', '--root', dir, '--now', '2026-11-15'], {
        cwd: dir,
        env: { YARN_ENABLE_SCRIPTS: '0' },
        stdout: (text) => {
          out += text;
        },
        stderr: () => undefined,
        clock: () => new Date('2026-11-16T12:00:00Z'),
      });
      expect(out).toContain('WARNING: the gate environment sets YARN_ENABLE_SCRIPTS');
    } finally {
      TempDir.remove(dir);
    }
  });
});

/**
 * `baseline --out` and `metadata --out` write files that `check` later reads
 * from the project root, so a relative path is from `--root`. An absolute path
 * used to be glued to the root (`<root>/<absolute>`) and was not written.
 */
describe('Cli baseline --out', () => {
  let dir: string;
  let elsewhere: string;

  beforeEach(() => {
    dir = GreenProject.create();
    elsewhere = TempDir.create();
  });

  afterEach(() => {
    TempDir.remove(dir);
    TempDir.remove(elsewhere);
  });

  const io = (cwd: string) => ({
    cwd,
    env: {},
    stdout: () => undefined,
    stderr: () => undefined,
    clock: () => GreenProject.NOW,
  });

  it('an absolute path as is, not under the root', async () => {
    const target = join(elsewhere, 'base.json');
    expect(await Cli.main(['baseline', '--root', dir, '--out', target], io(elsewhere))).toBe(0);
    expect(JSON.parse(readFileSync(target, 'utf8'))).toMatchObject({ dependencies: expect.any(Array) });
  });

  it('a relative path is from --root (check reads it), not from the working directory', async () => {
    expect(await Cli.main(['baseline', '--root', dir, '--out', 'base.json'], io(elsewhere))).toBe(0);
    expect(existsSync(join(dir, 'base.json'))).toBe(true);
    expect(existsSync(join(elsewhere, 'base.json'))).toBe(false);
  });
});
