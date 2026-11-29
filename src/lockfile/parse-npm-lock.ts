import { DEPENDENCY_FIELDS } from '../constants/dependency-fields.constant';
import { InputUnreadableError } from '../input-unreadable.error';
import { WorkspaceDirs } from '../project/workspace-dirs';
import type { DanglingReference } from '../types/dangling-reference.type';
import type { LockedDirect } from '../types/locked-direct.type';
import type { LockedPackage } from '../types/locked-package.type';
import type { Lockfile } from '../types/lockfile.type';
import { valueText } from '../value-text';
import { PackageOrigin } from './package-origin';

/**
 * package-lock.json (and npm-shrinkwrap.json) versions 2 and 3: the `packages` section.
 * Version 1 (npm 6) is refused: it has no flat list and no script flag.
 * npm writes `hasInstallScript` for every package with a script, so its
 * absence here means "no script", not "unknown".
 *
 * Packages from `bundleDependencies` (`inBundle: true`) arrive inside the archive of the
 * parent, but npm runs their install scripts: they are in the tree, with the source
 * `bundled` (the URL and integrity belong to the parent).
 */
export class ParseNpmLock {
  public static parse(text: string, path: string): Lockfile {
    let root: unknown;
    try {
      root = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new InputUnreadableError(path, `not JSON: ${(error as Error).message}`);
    }
    const lock = root as { lockfileVersion?: unknown; packages?: unknown };
    if (lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3) {
      throw new InputUnreadableError(
        path,
        `lockfileVersion ${valueText(lock.lockfileVersion)} is not supported (2 and 3 are supported, npm 7+)`,
      );
    }
    if (typeof lock.packages !== 'object' || lock.packages === null || Array.isArray(lock.packages)) {
      throw new InputUnreadableError(path, 'no packages section');
    }
    const lines = ParseNpmLock.keyLines(text);
    const entries = lock.packages as Record<string, unknown>;
    // Workspace projects are directories under the `workspaces` patterns of the root entry
    // (npm 7+ moves them there from package.json). Other entries outside
    // node_modules are targets of `file:`/`link:` links (`vendor/lib`, `../shared`):
    // the package is already represented by a link entry, and it is not a project of the
    // repository: its package.json is not read as a project.
    const rootEntry = entries[''];
    const patterns = WorkspaceDirs.patterns(
      'npm',
      typeof rootEntry === 'object' && rootEntry !== null ? (rootEntry as Record<string, unknown>) : {},
      {},
      { manifest: path, workspace: path },
    );
    const packages: LockedPackage[] = [];
    const importers: Record<string, Record<string, LockedDirect>> = Object.create(null);
    for (const [key, raw] of Object.entries(entries)) {
      if (typeof raw !== 'object' || raw === null) {
        throw new InputUnreadableError(path, `entry "${key}": expected an object`, lines.get(key));
      }
      const entry = raw as Record<string, unknown>;
      const line = lines.get(key);
      const at = key.lastIndexOf('node_modules/');
      if (at < 0) {
        if (key === '' || WorkspaceDirs.match('npm', patterns, [key]).length > 0) {
          importers[key === '' ? '.' : key] = ParseNpmLock.directsOf(entry, line);
        }
        continue;
      }
      const name = typeof entry.name === 'string' ? entry.name : key.slice(at + 'node_modules/'.length);
      const resolved = typeof entry.resolved === 'string' ? entry.resolved : undefined;
      if (entry.link === true) {
        packages.push({
          name,
          version: `link:${resolved ?? ''}`,
          key,
          ...(line === undefined ? {} : { line }),
          source: { kind: 'link', url: resolved ?? '' },
        });
        continue;
      }
      if (typeof entry.version !== 'string') {
        throw new InputUnreadableError(path, `entry "${key}": no version`, line);
      }
      packages.push({
        name,
        version: entry.version,
        key,
        ...(line === undefined ? {} : { line }),
        source:
          entry.inBundle === true
            ? { kind: 'bundled', url: key.slice(0, at).replace(/\/$/, '') }
            : PackageOrigin.fromUrl(resolved),
        ...(typeof entry.integrity === 'string' ? { integrity: entry.integrity } : {}),
        installScript: entry.hasInstallScript === true,
      });
    }
    return {
      kind: 'npm',
      path,
      packages: ParseNpmLock.link(packages, importers, entries),
      importers,
      dangling: ParseNpmLock.dangling(importers, entries),
    };
  }

  /**
   * Tree edges by the node lookup rule: a dependency of entry `a/node_modules/b`
   * is looked up in `a/node_modules/b/node_modules/<name>`, then up the directories to
   * the root. The package dependencies are `dependencies`, `optionalDependencies` and
   * `peerDependencies` if the peer is in the tree (npm 7+ installs a required
   * peer itself); one not found (declared and not installed) is not an edge.
   * A link (`link: true`) leads to the dependencies of its target. Direct dependencies
   * of projects get `target`, the key of the entry they resolved to.
   */
  private static link(
    packages: LockedPackage[],
    importers: Record<string, Record<string, LockedDirect>>,
    entries: Readonly<Record<string, unknown>>,
  ): LockedPackage[] {
    const resolveFrom = (location: string, name: string): string | undefined => {
      let dir = location;
      for (;;) {
        const candidate = `${dir === '' ? '' : `${dir}/`}node_modules/${name}`;
        if (Object.hasOwn(entries, candidate)) {
          return candidate;
        }
        if (dir === '') {
          return undefined;
        }
        const at = dir.lastIndexOf('/node_modules/');
        dir = at >= 0 ? dir.slice(0, at) : dir.startsWith('node_modules/') ? '' : ParseNpmLock.parentDir(dir);
      }
    };
    const depsOf = (location: string): string[] => {
      const entry = entries[location];
      if (typeof entry !== 'object' || entry === null) {
        return [];
      }
      const found = new Set<string>();
      for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
        const deps = (entry as Record<string, unknown>)[field];
        if (typeof deps !== 'object' || deps === null) {
          continue;
        }
        for (const name of Object.keys(deps)) {
          const target = resolveFrom(location, name);
          if (target !== undefined) {
            found.add(target);
          }
        }
      }
      return [...found];
    };
    for (const [importer, directs] of Object.entries(importers)) {
      const location = importer === '.' ? '' : importer;
      for (const [name, direct] of Object.entries(directs)) {
        const target = resolveFrom(location, name);
        if (target !== undefined) {
          directs[name] = { ...direct, target };
        }
      }
    }
    return packages.map((pkg) => {
      const location =
        pkg.source.kind === 'link' && pkg.source.url !== undefined && Object.hasOwn(entries, pkg.source.url)
          ? pkg.source.url
          : pkg.key;
      const deps = depsOf(location).filter((key) => key !== pkg.key);
      return deps.length === 0 ? pkg : { ...pkg, dependencies: deps };
    });
  }

  /** The parent directory of a path outside node_modules (`packages/a` → `packages`, `a` → the root). */
  private static parentDir(dir: string): string {
    const at = dir.lastIndexOf('/');
    return at >= 0 ? dir.slice(0, at) : '';
  }

  /**
   * A direct dependency of a project that has no `node_modules/<name>` entry either
   * in the project directory or in the root: npm will not install it, and the rules do not see it.
   */
  private static dangling(
    importers: Readonly<Record<string, Readonly<Record<string, LockedDirect>>>>,
    entries: Readonly<Record<string, unknown>>,
  ): DanglingReference[] {
    const dangling: DanglingReference[] = [];
    for (const [importer, directs] of Object.entries(importers)) {
      const own = importer === '.' ? '' : `${importer}/`;
      for (const [name, direct] of Object.entries(directs)) {
        if (
          !Object.hasOwn(entries, `${own}node_modules/${name}`) &&
          !Object.hasOwn(entries, `node_modules/${name}`)
        ) {
          dangling.push({
            importer,
            name,
            version: direct.specifier,
            ...(direct.line === undefined ? {} : { line: direct.line }),
          });
        }
      }
    }
    return dangling;
  }

  private static directsOf(
    entry: Record<string, unknown>,
    line: number | undefined,
  ): Record<string, LockedDirect> {
    const directs: Record<string, LockedDirect> = Object.create(null);
    for (const field of DEPENDENCY_FIELDS) {
      const deps = entry[field];
      if (typeof deps !== 'object' || deps === null) {
        continue;
      }
      for (const [name, specifier] of Object.entries(deps as Record<string, unknown>)) {
        if (typeof specifier === 'string') {
          directs[name] = { field, specifier, ...(line === undefined ? {} : { line }) };
        }
      }
    }
    return directs;
  }

  /** The line of an entry key of the packages section (npm writes them with an indent of 4). */
  private static keyLines(text: string): Map<string, number> {
    const lines = new Map<string, number>();
    text.split(/\r?\n/).forEach((line, index) => {
      const match = /^ {4}"((?:[^"\\]|\\.)*)": \{/.exec(line);
      if (match?.[1] !== undefined && !lines.has(match[1])) {
        lines.set(JSON.parse(`"${match[1]}"`) as string, index + 1);
      }
    });
    return lines;
  }
}
