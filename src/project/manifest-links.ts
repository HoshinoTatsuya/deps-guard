import { PackageOrigin } from '../lockfile/package-origin';
import type { LockedPackage } from '../types/locked-package.type';
import type { Lockfile } from '../types/lockfile.type';
import type { Manifest } from '../types/manifest.type';
import { DirectDependencies } from './direct-dependencies';

/**
 * `link:` links from package.json that are not in the lockfile: that is how pnpm writes with
 * `excludeLinksFromLockfile: true`. Without them a link outside the repository would not be
 * judged by the source rule.
 */
export class ManifestLinks {
  public static missing(manifests: readonly Manifest[], lock: Lockfile): LockedPackage[] {
    return manifests.flatMap((manifest) => {
      const locked = lock.importers?.[manifest.importer];
      return DirectDependencies.of(manifest)
        .filter((dep) => /^link:/i.test(dep.specifier) && !(locked && Object.hasOwn(locked, dep.name)))
        .map((dep) => ({
          name: dep.name,
          version: dep.specifier,
          key: `${manifest.importer} → ${dep.name}`,
          source: {
            kind: 'link' as const,
            url: PackageOrigin.linkTarget(manifest.importer, dep.specifier.slice('link:'.length)),
          },
        }));
    });
  }
}
