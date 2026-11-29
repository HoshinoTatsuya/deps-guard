import type { YamlValue } from './yaml-value.type';

/** A YAML mapping. */
export type YamlObject = { [key: string]: YamlValue };
