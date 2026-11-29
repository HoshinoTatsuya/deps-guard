import { execFileSync } from 'node:child_process';

/** git in a temporary spec directory: its own author, without system settings and signing. */
export class GitRepo {
  public static run(dir: string, args: readonly string[]): string {
    return execFileSync('git', ['-C', dir, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_NAME: 'spec',
        GIT_AUTHOR_EMAIL: 'spec@example.invalid',
        GIT_COMMITTER_NAME: 'spec',
        GIT_COMMITTER_EMAIL: 'spec@example.invalid',
      },
    }).trim();
  }

  /** Commit the whole working tree; return the commit sha. */
  public static commitAll(dir: string, message: string): string {
    GitRepo.run(dir, ['add', '-A']);
    GitRepo.run(dir, ['commit', '-q', '--no-gpg-sign', '-m', message]);
    return GitRepo.run(dir, ['rev-parse', 'HEAD']);
  }

  public static init(dir: string): void {
    GitRepo.run(dir, ['init', '-q', '-b', 'main']);
  }
}
