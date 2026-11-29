import type { LockedPackage } from './locked-package.type';

/** Parameters for downloading registry metadata into the cache. */
export interface FetchMetadataOptions {
  /** The default registry URL (`https://registry.npmjs.org/`). */
  readonly registry: string;
  /**
   * Scope registries (`@scope` → URL), as in `@scope:registry` of `.npmrc`: a scoped
   * package is taken from there, not from a package with the same name in the default registry.
   */
  readonly scopeRegistries?: Readonly<Record<string, string>>;
  readonly packages: readonly LockedPackage[];
  /** The ceiling of one request; 15 s by default. */
  readonly timeoutMs?: number;
  /**
   * The Authorization header (for example, `Bearer <token>`), only for the default
   * registry: it is not sent to scope registries and archive hosts.
   */
  readonly authorization?: string;
  /** Concurrent requests; 8 by default. */
  readonly concurrency?: number;
}
