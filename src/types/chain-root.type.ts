/** The start of a dependency chain: a direct dependency of a project and the tree package it resolved to. */
export interface ChainRoot {
  /** The project (`.` is the root). */
  readonly importer: string;
  /** The package.json field (`dependencies`, …) or pnpm `configDependencies`. */
  readonly field: string;
  /** The dependency key in the project (for an alias, the alias name). */
  readonly name: string;
  /** The tree package key (`LockedPackage.key`). */
  readonly key: string;
}
