import { lstatSync, readdirSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';

import { InputUnreadableError } from '../input-unreadable.error';
import type { Lockfile } from '../types/lockfile.type';

/**
 * Workspace project directories by the manager's own patterns: pnpm uses `packages`
 * from pnpm-workspace.yaml, npm and yarn use `workspaces` of the root package.json.
 * The directory is checked, not the list from the lockfile: a project the lockfile
 * does not know (yarn 1 does not store projects at all, a stale pnpm/npm lock) would otherwise
 * be judged by no rule.
 *
 * Supported are `*`, `?`, `**` and the `!pattern` exclusion; any other glob syntax,
 * `\\` (a separator on Windows, an escape on POSIX), a pattern outside the root
 * (`../x`, `/x`) are refused, not "nothing matched". `*` and `**` do not enter
 * hidden directories, while an explicit segment `.tools/*` does (as in the managers);
 * `node_modules` is never walked, for pnpm also `bower_components`,
 * `test` and `tests` (that is how pnpm itself looks for projects).
 *
 * Hidden directories are walked on disk too (as in the file list of the git revision
 * of the base: otherwise the base and the working tree would be judged by different selections). A directory
 * link and a directory deeper than {@link WorkspaceDirs.MAX_DEPTH} that the pattern
 * reaches are "not read": the gate did not check what the manager
 * will see in them.
 */
export class WorkspaceDirs {
  public static readonly MAX_DEPTH = 32;

  public static patterns(
    kind: Lockfile['kind'],
    rootManifest: Readonly<Record<string, unknown>>,
    pnpmSettings: Readonly<Record<string, unknown>>,
    labels: { manifest: string; workspace: string } = {
      manifest: 'package.json',
      workspace: 'pnpm-workspace.yaml',
    },
  ): string[] {
    const [raw, label, key] =
      kind === 'pnpm'
        ? [pnpmSettings.packages, labels.workspace, 'packages']
        : [WorkspaceDirs.npmWorkspaces(rootManifest.workspaces), labels.manifest, 'workspaces'];
    if (raw === undefined || raw === null) {
      return [];
    }
    if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string')) {
      throw new InputUnreadableError(label, `${key}: expected a list of directory patterns`);
    }
    for (const pattern of raw as string[]) {
      const body = pattern.replace(/^!/, '');
      if (
        /[[\]{}()\\]/.test(body) ||
        body === '' ||
        body.startsWith('/') ||
        /^[A-Za-z]:/.test(body) ||
        posix.normalize(body).split('/')[0] === '..'
      ) {
        throw new InputUnreadableError(
          label,
          `${key}: pattern "${pattern}" is outside the supported subset (*, ?, **, !exclusion; a path inside the root, the "/" separator)`,
        );
      }
    }
    return raw as string[];
  }

  /** Directories from `dirs` matching the patterns (the root `.` is not included: it is always checked). */
  public static match(
    kind: Lockfile['kind'],
    patterns: readonly string[],
    dirs: readonly string[],
  ): string[] {
    const include = patterns.filter((pattern) => !pattern.startsWith('!')).map(WorkspaceDirs.split);
    const exclude = patterns
      .filter((pattern) => pattern.startsWith('!'))
      .map((pattern) => WorkspaceDirs.split(pattern.slice(1)));
    const ignored = WorkspaceDirs.ignored(kind);
    return dirs.filter((dir) => {
      const path = dir.split('/');
      return (
        dir !== '.' &&
        !path.some((segment) => ignored.includes(segment)) &&
        include.some((pattern) => pattern.length > 0 && WorkspaceDirs.matches(pattern, path)) &&
        !exclude.some((pattern) => WorkspaceDirs.matches(pattern, path))
      );
    });
  }

  /**
   * Directories with package.json on disk (relative to the root) and directories that
   * were not read: links (not opened) and deeper than {@link MAX_DEPTH}.
   * `node_modules` and `.git` are not walked.
   */
  public static onDisk(root: string): { dirs: string[]; unread: string[] } {
    const found: string[] = [];
    const unread: string[] = [];
    const walk = (relative: string, depth: number): void => {
      for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git') {
          continue;
        }
        const child = relative === '' ? entry.name : `${relative}/${entry.name}`;
        if (entry.isSymbolicLink() && WorkspaceDirs.isDirectory(join(root, child))) {
          unread.push(child);
          continue;
        }
        if (!entry.isDirectory()) {
          continue;
        }
        if (depth >= WorkspaceDirs.MAX_DEPTH) {
          unread.push(child);
          continue;
        }
        if (WorkspaceDirs.isFile(join(root, child, 'package.json'))) {
          found.push(child);
        }
        walk(child, depth + 1);
      }
    };
    walk('', 0);
    return { dirs: found.sort(), unread: unread.sort() };
  }

  /** Directories from `dirs` that an inclusion pattern reaches (or reaches below). */
  public static reachable(
    kind: Lockfile['kind'],
    patterns: readonly string[],
    dirs: readonly string[],
  ): string[] {
    const include = patterns.filter((pattern) => !pattern.startsWith('!')).map(WorkspaceDirs.split);
    const ignored = WorkspaceDirs.ignored(kind);
    return dirs.filter((dir) => {
      const path = dir.split('/');
      return (
        !path.some((segment) => ignored.includes(segment)) &&
        include.some((pattern) => pattern.length > 0 && WorkspaceDirs.reaches(pattern, path))
      );
    });
  }

  /** Directories with package.json by the file list (a git revision). */
  public static fromFiles(files: readonly string[]): string[] {
    return files
      .filter((file) => file.endsWith('/package.json'))
      .map((file) => file.slice(0, -'/package.json'.length))
      .sort();
  }

  private static npmWorkspaces(value: unknown): unknown {
    // yarn 1 also allows the form `{ "packages": [...], "nohoist": [...] }`.
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as { packages?: unknown }).packages
      : value;
  }

  private static split(pattern: string): string[] {
    return posix
      .normalize(pattern)
      .replace(/^\.\//, '')
      .replace(/\/$/, '')
      .split('/')
      .filter((segment) => segment !== '' && segment !== '.');
  }

  private static ignored(kind: Lockfile['kind']): readonly string[] {
    return kind === 'pnpm' ? ['node_modules', 'bower_components', 'test', 'tests'] : ['node_modules'];
  }

  /** The pattern matches `path` or some directory below it. */
  private static reaches(pattern: readonly string[], path: readonly string[]): boolean {
    const [head, ...rest] = pattern;
    if (path.length === 0) {
      return true;
    }
    if (head === '**') {
      // `**` does not enter hidden directories, but an explicit segment starting with "." may follow in the pattern.
      return !path.some((segment) => segment.startsWith('.')) || WorkspaceDirs.reaches(rest, path);
    }
    const name = path[0] as string;
    return (
      head !== undefined && WorkspaceDirs.segment(head, name) && WorkspaceDirs.reaches(rest, path.slice(1))
    );
  }

  private static isDirectory(path: string): boolean {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  }

  private static isFile(path: string): boolean {
    try {
      return lstatSync(path).isFile();
    } catch {
      return false;
    }
  }

  private static matches(pattern: readonly string[], path: readonly string[]): boolean {
    const [head, ...rest] = pattern;
    if (head === undefined) {
      return path.length === 0;
    }
    if (head === '**') {
      for (let skip = 0; skip <= path.length; skip += 1) {
        if (skip > 0 && (path[skip - 1] as string).startsWith('.')) {
          return false;
        }
        if (WorkspaceDirs.matches(rest, path.slice(skip))) {
          return true;
        }
      }
      return false;
    }
    const name = path[0];
    return (
      name !== undefined && WorkspaceDirs.segment(head, name) && WorkspaceDirs.matches(rest, path.slice(1))
    );
  }

  private static segment(pattern: string, name: string): boolean {
    if (name.startsWith('.') && !pattern.startsWith('.')) {
      return false;
    }
    const source = pattern.replace(/[.*+?^${}()|[\]\\]/g, (char) =>
      char === '*' ? '[^/]*' : char === '?' ? '[^/]' : `\\${char}`,
    );
    return new RegExp(`^${source}$`).test(name);
  }
}
