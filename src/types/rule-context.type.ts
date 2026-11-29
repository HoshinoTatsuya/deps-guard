import type { DepsGuardConfig } from './deps-guard-config.type';
import type { Lockfile } from './lockfile.type';
import type { Manifest } from './manifest.type';
import type { PackageMetadata } from './package-metadata.type';
import type { VersionCatalogs } from './version-catalogs.type';
import type { YamlDocument } from './yaml-document.type';

/** Everything a rule knows about the project. Rules do not read the disk themselves, except lazy sources. */
export interface RuleContext {
  readonly root: string;
  readonly config: DepsGuardConfig;
  /** The configuration path for findings about it. */
  readonly configPath: string;
  readonly lock: Lockfile;
  readonly manifests: readonly Manifest[];
  /** The root pnpm-workspace.yaml (pnpm only); `undefined` means there is no file. */
  readonly pnpmWorkspace?: YamlDocument;
  /** Version catalogs (`catalog:`): pnpm uses pnpm-workspace.yaml, yarn 4.10+ uses `.yarnrc.yml`; none means from pnpmWorkspace. */
  readonly catalogs?: VersionCatalogs;
  /** Registry metadata: name → document (the cache in the repository and/or passed by the caller). */
  readonly metadata: ReadonlyMap<string, PackageMetadata>;
  /** The base git revision from the call (overrides the configuration). */
  readonly baseRef?: string;
  readonly now: Date;
  /** Popular names for the similar name check. */
  readonly popular: () => readonly string[];
  /** Reading a file of the base revision: `undefined` means the revision has no such file. */
  readonly gitShow: (ref: string, path: string) => string | undefined;
  /** Files of the base revision under the project root (paths from the root). */
  readonly gitList: (ref: string) => string[];
}
