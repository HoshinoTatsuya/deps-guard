import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { GreenProject } from '../testing/green-project';
import { TempDir } from '../testing/temp-dir';

jest.setTimeout(120_000);

const JEST = join(__dirname, '..', '..', 'node_modules', 'jest', 'bin', 'jest.js');
const GATE = join(__dirname, '..', '..', 'dist', 'jest', 'deps-guard-gate.js');

interface JestJson {
  numPassedTests: number;
  numFailedTests: number;
  numPendingTests: number;
  testResults: Array<{
    assertionResults: Array<{ title: string; status: string; failureMessages: string[] }>;
  }>;
}

/** A nested jest (one worker) on a spec that calls the built gate. */
const runGate = (dir: string): Promise<JestJson> =>
  new Promise((resolve, reject) => {
    TempDir.write(dir, {
      'gate.spec.js': `const { depsGuardGate } = require(${JSON.stringify(GATE)});\ndepsGuardGate({ root: __dirname, now: new Date(${JSON.stringify(GreenProject.NOW.toISOString())}) });\n`,
    });
    execFile(
      process.execPath,
      [
        JEST,
        '--rootDir',
        dir,
        '--maxWorkers=1',
        '--ci',
        '--config',
        JSON.stringify({ testEnvironment: 'node', transform: {}, testMatch: ['**/gate.spec.js'] }),
        '--json',
        '--outputFile',
        join(dir, 'result.json'),
      ],
      { cwd: dir, timeout: 90_000 },
      (error) => {
        try {
          resolve(JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')) as JestJson);
        } catch {
          reject(error ?? new Error('the nested jest did not write a result'));
        }
      },
    );
  });

describe('depsGuardGate', () => {
  let dir: string;

  beforeEach(() => {
    dir = GreenProject.create();
  });

  afterEach(() => {
    TempDir.remove(dir);
  });

  it('a green project: a test per rule, all passed', async () => {
    const result = await runGate(dir);
    expect([result.numPassedTests, result.numFailedTests, result.numPendingTests]).toEqual([9, 0, 0]);
  });

  it('a violation is a red test of its rule with the finding in the message; a disabled one is a skip with the reason in the name', async () => {
    const config = GreenProject.config();
    TempDir.write(dir, {
      'deps-guard.json': JSON.stringify({
        ...config,
        floatingRanges: {},
        disabled: { typosquatting: 'our own popular package list is not assembled yet' },
      }),
    });
    const result = await runGate(dir);
    expect([result.numPassedTests, result.numFailedTests, result.numPendingTests]).toEqual([7, 1, 1]);
    const assertions = result.testResults.flatMap((file) => file.assertionResults);
    const failed = assertions.filter((item) => item.status === 'failed');
    expect(failed.map((item) => item.title)).toEqual([expect.stringMatching(/^floating-range: /)]);
    expect(failed[0]?.failureMessages.join('\n')).toContain('semver');
    expect(assertions.filter((item) => item.status === 'pending').map((item) => item.title)).toEqual([
      'typosquatting [disabled: our own popular package list is not assembled yet]',
    ]);
  });
});
