import type { YamlRawLine } from './yaml-raw-line.type';
import type { YamlSourceLine } from './yaml-source-line.type';

/**
 * The parse position in a document and the line numbers of its mapping keys. Lines
 * are kept as is: a block scalar needs empty lines, comments and
 * trailing spaces that the structural parse skips. `replaced` is the
 * significant line that replaced line `index` (the compact form
 * `- key: …` and `: key: …` is parsed as a mapping with the content indent).
 */
export interface YamlCursor {
  readonly lines: readonly YamlRawLine[];
  index: number;
  replaced?: { readonly index: number; readonly line: YamlSourceLine };
  readonly keyLines: WeakMap<object, Map<string, number>>;
}
