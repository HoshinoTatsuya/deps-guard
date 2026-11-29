/** What an entry `key: specifier` installs: the real package name and the range. */
export interface PackageTarget {
  /** The package name in the registry: for an `npm:` alias, the target name, not the key. */
  readonly name: string;
  /** The version range (for an alias, the part after `name@`; empty means the latest tag). */
  readonly range: string;
  /** The target name differs from the package.json key. */
  readonly aliased: boolean;
}
