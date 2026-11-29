import type { YamlValue } from './yaml-value.type';

/** A YAML document and the line numbers of its mapping keys (for the path and line in a finding). */
export interface YamlDocument {
  readonly value: YamlValue;
  /** The line (from 1) a mapping key is declared on; `undefined` means no such key. */
  lineOf(owner: object, key: string): number | undefined;
}
