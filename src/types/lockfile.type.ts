import type { DanglingReference } from './dangling-reference.type';
import type { LockedCatalogEntry } from './locked-catalog-entry.type';
import type { LockedConfigDependency } from './locked-config-dependency.type';
import type { LockedDirect } from './locked-direct.type';
import type { LockedPackage } from './locked-package.type';

/** A parsed lockfile in a form shared by pnpm, npm and yarn. */
export interface Lockfile {
  /** `yarn` — yarn 1 (classic), `yarn-berry` — yarn 2+. */
  readonly kind: 'pnpm' | 'npm' | 'yarn' | 'yarn-berry';
  /** The path relative to the project root. */
  readonly path: string;
  readonly packages: readonly LockedPackage[];
  /**
   * Direct dependencies by project (`.` is the root, otherwise a workspace directory).
   * `undefined` means the format does not store direct dependencies (yarn v1): the comparison goes
   * by the `name@specifier` entry keys.
   */
  readonly importers?: Readonly<Record<string, Readonly<Record<string, LockedDirect>>>>;
  /** yarn v1 and berry: the set of `name@specifier` keys (for berry without the `::locator=` binding). */
  readonly selectors?: ReadonlySet<string>;
  /** pnpm: the lockfile `overrides` (selector → specifier): overridden specifiers of direct dependencies. */
  readonly overrides?: Readonly<Record<string, string>>;
  /** pnpm `excludeLinksFromLockfile: true`: `link:` dependencies are not written into importers. */
  readonly linksOmitted?: boolean;
  /**
   * pnpm 9.5+: the version catalog ranges the tree was resolved by
   * (`catalogs.<catalog>.<package>.specifier`; the default catalog is `default`).
   * `undefined` means no section (the project does not use catalogs).
   */
  readonly catalogs?: Readonly<Record<string, Readonly<Record<string, LockedCatalogEntry>>>>;
  /** pnpm: config dependencies (the environment document), name → entry. */
  readonly configDependencies?: Readonly<Record<string, LockedConfigDependency>>;
  /**
   * yarn berry: the direct dependencies of a project are written as one list, without splitting
   * into dependencies/devDependencies: the field is not compared during the check.
   */
  readonly directFieldsMerged?: boolean;
  /**
   * yarn berry: `__metadata.version` is the file format. It shows the generation of the
   * yarn that installs the project: format 9+ is written by yarn 4.14+ (the scripts of
   * dependencies are forbidden by default), and an older yarn in CI will not accept a newer format
   * (`--immutable` refuses: it would rewrite the format version).
   */
  readonly berryFormat?: number;
  /** yarn berry: `__metadata.cacheKey`, the prefix the checksum is verified with. */
  readonly cacheKey?: string;
  /** Direct dependencies that refer to a package the lockfile does not have. */
  readonly dangling?: readonly DanglingReference[];
}
