import { posix } from 'node:path';

import { PackageOrigin } from '../lockfile/package-origin';
import type { YamlObject } from '../types/yaml-object.type';
import { PnpmCatalog } from './pnpm-catalog';

/**
 * What dependency is declared: a registry package is its real name (for
 * an `npm:` alias, the target name); a package not from a registry is the name and the source
 * `name@source` (git: the URL without the commit, an archive: the URL, a directory and an archive on
 * disk: the path from the root, a link: its target). A package.json key under which
 * the source was changed (`aa-lib: ^1.0.0` → `aa-lib: https://…/bb-lib-1.0.0.tgz`,
 * → `aa-lib: git+https://…`) is another dependency: someone else's code is installed under the old
 * name. A change of the git commit stays the same dependency.
 * `workspace:` is a project of this same repository, by name; `catalog:` is by the entry
 * of the pnpm-workspace.yaml catalog.
 */
export class DependencyIdentity {
  public static of(name: string, specifier: string, importer: string, pnpmSettings: YamlObject): string {
    const catalog = PnpmCatalog.lookup(pnpmSettings, name, specifier);
    const spec = catalog?.range ?? specifier;
    const source = PackageOrigin.fromSpecifier(spec, importer);
    switch (source.kind) {
      case 'registry-default':
        return PackageOrigin.target(name, spec).name;
      case 'file':
      case 'directory': {
        const path = (source.url ?? '').replace(/^file:/i, '');
        return `${name}@file:${PackageOrigin.isAbsolute(path) ? path : posix.normalize(posix.join(importer, path))}`;
      }
      case 'link':
        return `${name}@link:${source.url ?? ''}`;
      case 'unknown':
        return /^workspace:/i.test(spec) ? name : `${name}@${spec.trim()}`;
      default:
        return `${name}@${source.url ?? spec.trim()}`;
    }
  }
}
