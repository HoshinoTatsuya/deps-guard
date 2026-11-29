/** A pnpm config dependency as the lockfile wrote it (`importers['.'].configDependencies`). */
export interface LockedConfigDependency {
  readonly specifier: string;
  readonly version?: string;
  readonly line?: number;
  /** The package key (`LockedPackage.key`) installed by this dependency; none means the package is not in the tree. */
  readonly target?: string;
}
