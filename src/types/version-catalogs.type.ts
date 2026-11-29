import type { YamlObject } from './yaml-object.type';

/** The manager's version catalogs: settings with the `catalog`/`catalogs` keys and the file they are written in. */
export interface VersionCatalogs {
  readonly settings: YamlObject;
  readonly file: string;
}
