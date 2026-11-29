/**
 * A gate input was not read: no file, broken JSON/YAML, an unknown configuration
 * key, an unsupported lockfile format. The gate answers "not verified",
 * not "clean": an unread lockfile is an unverified tree.
 */
export class InputUnreadableError extends Error {
  public constructor(
    /** The file relative to the project root. */
    public readonly path: string,
    detail: string,
    public readonly line?: number,
  ) {
    super(`${path}${line === undefined ? '' : `:${line}`}: ${detail}`);
    this.name = 'InputUnreadableError';
  }
}
