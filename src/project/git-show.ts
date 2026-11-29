import { execFileSync } from 'node:child_process';

/**
 * A file from a git revision. No revision is an error (the base was not read, that is not
 * "no new dependencies"); no file in the revision gives `undefined` (the project
 * appeared after the base, all its dependencies are new).
 */
export class GitShow {
  private static readonly TIMEOUT_MS = 30_000;

  public static reader(root: string): (ref: string, path: string) => string | undefined {
    const verified = new Set<string>();
    return (ref, path) => {
      if (!verified.has(ref)) {
        if (
          ref.startsWith('-') ||
          GitShow.git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) === undefined
        ) {
          throw new Error(
            `git revision of the base "${ref}" not found (CI needs clone depth and a fetch of the base branch)`,
          );
        }
        verified.add(ref);
      }
      const spec = `${ref}:./${path}`;
      if (GitShow.git(root, ['cat-file', '-e', spec]) === undefined) {
        return undefined;
      }
      const text = GitShow.git(root, ['show', spec]);
      if (text === undefined) {
        throw new Error(`git show ${spec} failed`);
      }
      return text;
    };
  }

  /** Revision files under the project directory (paths from the project root). No revision is an error. */
  public static lister(root: string): (ref: string) => string[] {
    return (ref) => {
      const text = ref.startsWith('-')
        ? undefined
        : GitShow.git(root, ['ls-tree', '-r', '--name-only', '-z', ref]);
      if (text === undefined) {
        throw new Error(`git ls-tree ${ref} failed (CI needs clone depth and a fetch of the base branch)`);
      }
      return text.split('\0').filter((file) => file !== '');
    };
  }

  private static git(root: string, args: string[]): string | undefined {
    try {
      return execFileSync('git', ['-C', root, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: GitShow.TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch {
      return undefined;
    }
  }
}
