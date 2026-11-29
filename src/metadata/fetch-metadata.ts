import { INSTALL_HOOKS } from '../constants/install-hooks.constant';
import type { FetchMetadataOptions } from '../types/fetch-metadata-options.type';
import type { LockedPackage } from '../types/locked-package.type';
import type { PackageMetadata } from '../types/package-metadata.type';

/**
 * Registry metadata for the lockfile packages: publish dates of exactly the versions
 * in the tree, and the install script flag. Each request has its own
 * ceiling: a hung registry gives an error for the package, not an endless wait.
 * A package that could not be fetched goes to `errors`, not into the cache with
 * empty data: an empty entry would look checked.
 *
 * The document is taken from the registry the package is installed from: an archive by URL
 * from the registry that owns the URL (the `<registry>/<name>/-/<file>` layout;
 * a URL outside the layout is an error, not the data of a public package with the same name);
 * a scoped package from `scopeRegistries`; the rest from `registry`.
 */
export class FetchMetadata {
  public static readonly DEFAULT_TIMEOUT_MS = 15_000;

  public static async run(
    options: FetchMetadataOptions,
  ): Promise<{ metadata: Record<string, PackageMetadata>; errors: string[] }> {
    const versions = new Map<string, Set<string>>();
    const origins = new Map<string, Set<string>>();
    const errors: string[] = [];
    for (const pkg of options.packages) {
      if (pkg.source.kind === 'registry-default' || pkg.source.kind === 'tarball') {
        const origin = FetchMetadata.registryOf(options, pkg);
        if (origin === undefined) {
          errors.push(
            `${pkg.name}@${pkg.version}: archive URL ${pkg.source.url ?? ''} is not in the registry layout; it is unknown where to take the metadata from`,
          );
          continue;
        }
        const set = versions.get(pkg.name) ?? new Set<string>();
        set.add(pkg.version);
        versions.set(pkg.name, set);
        origins.set(pkg.name, (origins.get(pkg.name) ?? new Set<string>()).add(origin));
      }
    }
    for (const [name, set] of origins) {
      if (set.size > 1) {
        versions.delete(name);
        errors.push(
          `${name}: the package is installed from several registries (${[...set].sort().join(', ')}); the metadata is ambiguous`,
        );
      }
    }
    const metadata: Record<string, PackageMetadata> = {};
    const queue = [...versions.keys()].sort();
    const worker = async (): Promise<void> => {
      for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
        try {
          const registry = [...(origins.get(name) ?? [])][0] as string;
          const { found, missing } = await FetchMetadata.one(
            options,
            registry,
            name,
            versions.get(name) ?? new Set(),
          );
          if (Object.keys(found.time ?? {}).length > 0) {
            metadata[name] = found;
          }
          if (missing.length > 0) {
            errors.push(
              `${name}: the registry document has no versions ${missing.join(', ')} (unpublished or a foreign registry)`,
            );
          }
        } catch (error) {
          errors.push(`${name}: ${(error as Error).message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? 8) }, () => worker()));
    return { metadata, errors: errors.sort() };
  }

  /** The registry the package is installed from; `undefined` means an archive by URL outside the registry layout. */
  private static registryOf(options: FetchMetadataOptions, pkg: LockedPackage): string | undefined {
    if (pkg.source.kind === 'tarball') {
      const url = pkg.source.url ?? '';
      const marker = `/${pkg.name}/-/`;
      // `%2f` and `%2F` are the same percent-encoding of `/`.
      const encoded = `/${pkg.name.replace('/', '%2f')}/-/`;
      const at =
        url.indexOf(marker) >= 0 ? url.indexOf(marker) : url.toLowerCase().indexOf(encoded.toLowerCase());
      return at > 0 && URL.canParse(url) ? FetchMetadata.base(url.slice(0, at + 1)) : undefined;
    }
    const scope = pkg.name.startsWith('@') ? pkg.name.slice(0, pkg.name.indexOf('/')) : undefined;
    const scoped = scope === undefined ? undefined : options.scopeRegistries?.[scope];
    return FetchMetadata.base(scoped ?? options.registry);
  }

  private static base(registry: string): string {
    return registry.endsWith('/') ? registry : `${registry}/`;
  }

  private static async one(
    options: FetchMetadataOptions,
    base: string,
    name: string,
    wanted: Set<string>,
  ): Promise<{ found: PackageMetadata; missing: string[] }> {
    const url = new URL(name.replace('/', '%2f'), base);
    // Credentials in the URL (`https://user:pass@…` from .npmrc): fetch does not accept such a URL.
    // They are not used and go nowhere: Authorization is set by
    // DEPS_GUARD_REGISTRY_AUTH (`options.authorization`).
    url.username = '';
    url.password = '';
    const ownRegistry = base === FetchMetadata.base(options.registry);
    const response = await fetch(url, {
      headers: {
        accept: 'application/json',
        ...(options.authorization === undefined || !ownRegistry
          ? {}
          : { authorization: options.authorization }),
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? FetchMetadata.DEFAULT_TIMEOUT_MS),
      redirect: 'error',
    });
    if (!response.ok) {
      throw new Error(`registry answered ${response.status}`);
    }
    const document = (await response.json()) as {
      time?: Record<string, unknown>;
      versions?: Record<
        string,
        { hasInstallScript?: unknown; scripts?: Record<string, unknown>; gypfile?: unknown }
      >;
    };
    const time: Record<string, string> = {};
    const versions: Record<string, { hasInstallScript: boolean }> = {};
    const missing: string[] = [];
    for (const version of [...wanted].sort()) {
      const stamp = FetchMetadata.own(document.time, version);
      const manifest = FetchMetadata.own(document.versions, version);
      // A version without a date or without a manifest is not written at all: an empty entry would look checked.
      if (typeof stamp !== 'string' || typeof manifest !== 'object' || manifest === null) {
        missing.push(version);
        continue;
      }
      time[version] = stamp;
      const scripts = manifest.scripts ?? {};
      versions[version] = {
        hasInstallScript:
          manifest.hasInstallScript === true ||
          manifest.gypfile === true ||
          INSTALL_HOOKS.some((hook) => typeof FetchMetadata.own(scripts, hook) === 'string'),
      };
    }
    return { found: { time, versions }, missing };
  }

  private static own<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
    return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
  }
}
