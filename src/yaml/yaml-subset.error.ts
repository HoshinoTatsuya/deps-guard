/**
 * Text outside the supported YAML subset or with a broken structure.
 * The parser does not guess: "did not understand" is a refusal with a line number, not a skip.
 */
export class YamlSubsetError extends Error {
  public constructor(
    public readonly line: number,
    /** The reason without the line number: the caller sets its own path and line. */
    public readonly detail: string,
  ) {
    super(`line ${line}: ${detail}`);
    this.name = 'YamlSubsetError';
  }
}
