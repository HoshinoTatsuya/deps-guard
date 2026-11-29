import type { Lockfile } from '../types/lockfile.type';
import type { VersionCatalogs } from '../types/version-catalogs.type';
import type { YamlDocument } from '../types/yaml-document.type';
import { PnpmWorkspace } from './pnpm-workspace';
import { YarnrcYml } from './yarnrc-yml';

/**
 * Version catalogs (`catalog:`) of the project's manager: pnpm uses pnpm-workspace.yaml,
 * yarn 4.10+ uses `.yarnrc.yml` (the same `catalog` and `catalogs` keys); npm and
 * yarn 1 have no catalogs.
 */
export class CatalogSettings {
  public static of(
    kind: Lockfile['kind'],
    pnpmWorkspace: YamlDocument | undefined,
    yarnrc: YamlDocument | undefined,
  ): VersionCatalogs {
    if (kind === 'yarn-berry') {
      return { settings: YarnrcYml.settings(yarnrc), file: YarnrcYml.FILE };
    }
    return {
      settings: kind === 'pnpm' ? PnpmWorkspace.settings(pnpmWorkspace) : Object.create(null),
      file: PnpmWorkspace.FILE,
    };
  }
}
