/** A value of the parsed YAML subset: scalars are strings, except true/false/null. */
export type YamlValue = string | boolean | null | YamlValue[] | { [key: string]: YamlValue };
