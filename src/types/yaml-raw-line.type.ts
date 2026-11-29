/** A YAML document line as is (without the newline) and its number (from 1). */
export interface YamlRawLine {
  readonly raw: string;
  readonly no: number;
}
