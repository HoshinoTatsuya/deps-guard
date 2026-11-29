/** A significant YAML line: the indent, the text without the indent and trailing spaces, the number (from 1). */
export interface YamlSourceLine {
  readonly indent: number;
  readonly text: string;
  readonly no: number;
}
