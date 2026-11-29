/** An entry of the banned package list (`bannedPackages`): the package name in the registry and why it must not be installed. */
export interface BannedPackage {
  /** The package name in the registry (`x` or `@scope/x`), without a version or range. */
  readonly name: string;
  /** Why the package is banned (at least 30 visible characters): it goes into the finding. */
  readonly reason: string;
}
