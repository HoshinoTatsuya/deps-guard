import type { DepsGuardConfig } from './deps-guard-config.type';
import type { PackageMetadata } from './package-metadata.type';

/** Check parameters. */
export interface CheckOptions {
  /** The project root (the directory of package.json and the lockfile). */
  readonly root: string;
  /** The configuration; without it the root `deps-guard.json` is read. */
  readonly config?: DepsGuardConfig;
  /** The base git revision for new dependencies (overrides the configuration). */
  readonly baseRef?: string;
  /** Registry metadata from the caller; supplements and overrides the cache from the configuration. */
  readonly metadata?: Readonly<Record<string, PackageMetadata>>;
  /** "Now" for the freshness threshold; the current time by default. */
  readonly now?: Date;
  /**
   * The environment the gate runs in (by default the process environment): it
   * is used to print a warning about `YARN_*` variables yarn takes
   * on top of `.yarnrc.yml`. Values are neither read nor printed, only names.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
}
