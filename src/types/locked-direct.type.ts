/** A direct dependency of a project (importer) as the lockfile wrote it. */
export interface LockedDirect {
  readonly field: 'dependencies' | 'devDependencies' | 'optionalDependencies';
  readonly specifier: string;
  readonly version?: string;
  readonly line?: number;
  /** The package key (`LockedPackage.key`) installed by this dependency; none means the package is not in the tree. */
  readonly target?: string;
}
