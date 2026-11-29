/** package.json of a project or a workspace package. */
export interface Manifest {
  /** The directory relative to the root (`.` is the root). */
  readonly importer: string;
  /** The path to package.json relative to the root. */
  readonly path: string;
  readonly json: Readonly<Record<string, unknown>>;
  /** The line of a dependency key in the file: `field/name` → line number. */
  readonly lines: ReadonlyMap<string, number>;
}
