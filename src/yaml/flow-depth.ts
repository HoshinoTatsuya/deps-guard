import { YamlSubsetError } from './yaml-subset.error';

/**
 * The depth of unclosed `{`/`[` of a multi-line flow collection, counted as
 * lines are read: each line is scanned once. Recounting over the whole
 * accumulated text on every line made parsing quadratic: a collection
 * of 16 thousand lines took seconds to read, and any PR can send one.
 *
 * A quoted string not closed by the end of a file line is refused: a newline
 * inside quotes is folded differently by different parsers.
 */
export class FlowDepth {
  private depth = 0;

  private quote: string | undefined;

  private closed = false;

  /** Add a piece of text; the result is the depth after it (0 means the collection is closed). */
  public feed(piece: string, no: number): number {
    for (let index = 0; index < piece.length && !this.closed; index += 1) {
      const char = piece[index] as string;
      if (this.quote === '"' && char === '\\') {
        index += 1;
      } else if (this.quote !== undefined) {
        this.quote = char === this.quote ? undefined : this.quote;
      } else if (char === "'" || char === '"') {
        this.quote = char;
      } else if (char === '{' || char === '[') {
        this.depth += 1;
      } else if (char === '}' || char === ']') {
        this.depth -= 1;
        this.closed = this.depth === 0;
      }
    }
    if (this.quote !== undefined) {
      throw new YamlSubsetError(no, 'a quoted string continues on another line');
    }
    return this.closed ? 0 : this.depth;
  }
}
