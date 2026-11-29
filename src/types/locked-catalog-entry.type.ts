/** A pnpm version catalog entry as the lockfile wrote it (`catalogs.<name>.<package>`). */
export interface LockedCatalogEntry {
  readonly specifier: string;
  readonly line?: number;
}
