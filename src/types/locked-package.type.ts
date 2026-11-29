import type { PackageSource } from './package-source.type';

/** A dependency tree package as the lockfile wrote it. */
export interface LockedPackage {
  readonly name: string;
  readonly version: string;
  /** The entry key in the lockfile (for the message). */
  readonly key: string;
  readonly line?: number;
  readonly source: PackageSource;
  readonly integrity?: string;
  /**
   * Whether there is an install script according to the lockfile ITSELF: `true`/`false` means
   * known, `undefined` means the format does not store it (pnpm lockfile v9, yarn).
   */
  readonly installScript?: boolean;
  /**
   * pnpm: a package from `packageManagerDependencies` of the environment document (pnpm itself and
   * its dependencies). It is installed by the pnpm self-install when switching to the
   * pinned version, with its own build policy: project decisions
   * (`allowBuilds`, `permissions`) do not apply to it, and it does not run the scripts of
   * `pnpm` itself (measured on pnpm 12.11.0 → 12.21.0).
   */
  readonly packageManager?: true;
  /** yarn 2+: the platform condition of the package (`conditions: os=darwin & cpu=arm64`). */
  readonly conditions?: string;
  /**
   * Keys ({@link LockedPackage.key}) of the tree packages this package
   * gets on install: `dependencies`, `optionalDependencies` and
   * resolved peer dependencies (pnpm and npm install a required peer themselves).
   * A declared and not installed peer is not included: the package is not in the tree.
   * No field means the package has no dependencies in the tree.
   */
  readonly dependencies?: readonly string[];
}
