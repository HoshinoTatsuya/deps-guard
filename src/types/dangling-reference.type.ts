/** A direct dependency pointing to a package that is not in the lockfile. */
export interface DanglingReference {
  /** The project (`.` is the root). */
  readonly importer: string;
  readonly name: string;
  /** The version or reference as written for the direct dependency. */
  readonly version: string;
  readonly line?: number;
}
