import { execFile } from 'node:child_process';
import { join } from 'node:path';

/**
 * Running the built bin of the package (`pnpm test` builds dist before the specs) in the
 * project directory. Asynchronously: a spec with a fake registry in the same
 * process would otherwise block its event loop. Its own ceiling: a hung
 * CLI fails as a test instead of holding the run.
 */
export class RunBin {
  public static readonly BIN = join(__dirname, '..', '..', 'bin', 'deps-guard.cjs');

  public static run(
    cwd: string,
    args: readonly string[],
    env: Readonly<Record<string, string>> = {},
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      execFile(
        process.execPath,
        [RunBin.BIN, ...args],
        { cwd, env: { ...process.env, ...env }, timeout: 60_000, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => {
          const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
          resolve({ code, stdout, stderr });
        },
      );
    });
  }
}
