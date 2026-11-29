import type { AllowList } from './allow-list.type';
import type { BannedPackage } from './banned-package.type';
import type { BaselineSource } from './baseline-source.type';
import type { DependencyField } from './dependency-field.type';
import type { RangeKind } from './range-kind.type';
import type { RuleId } from './rule-id.type';

/** The gate configuration (`deps-guard.json` in the project root). An unknown key is refused. */
export interface DepsGuardConfig {
  /** The lockfile relative to the root; without the key, the only one of pnpm-lock.yaml, package-lock.json, yarn.lock. */
  readonly lockfile?: string;
  /** Disabled rules: rule → reason. */
  readonly disabled?: Readonly<Partial<Record<RuleId, string>>>;
  readonly newDependencies?: {
    readonly baseline?: BaselineSource;
    /** Dependency name → the reason it appeared. */
    readonly allow?: AllowList;
  };
  readonly installScripts?: {
    /** Package name → why its install script can be trusted. */
    readonly allow?: AllowList;
    /**
     * For npm and yarn (they cannot allow scripts by a list): how CI
     * forbids the other scripts (for example, `npm ci --ignore-scripts` and
     * an explicit `npm rebuild` of the allowed ones). Without the key, "not verified".
     */
    readonly othersBlockedBy?: string;
  };
  readonly sources?: {
    /** Allowed registries (URL prefixes). Empty means none is allowed. */
    readonly registries?: readonly string[];
    /** The registry packages without a URL in the lockfile are installed from. */
    readonly defaultRegistry?: string;
    /** Package name → why it may have a non-registry source (git, file, http). */
    readonly allow?: AllowList;
  };
  readonly typosquatting?: {
    /** A custom popular package list (JSON `{ "names": [...] }`) instead of the built-in one. */
    readonly popularFile?: string;
    readonly allow?: AllowList;
  };
  readonly freshness?: {
    /** The threshold in days; 7 by default. */
    readonly minAgeDays?: number;
    /** The registry metadata cache in the repository (`deps-guard metadata`). */
    readonly metadataFile?: string;
    /** `name@version` → the reason to take a fresh version. */
    readonly allow?: AllowList;
  };
  readonly floatingRanges?: {
    /** Forbidden kinds; all by default. */
    readonly forbid?: readonly RangeKind[];
    /** Checked fields; all three by default. */
    readonly fields?: readonly DependencyField[];
    readonly allow?: AllowList;
  };
  /**
   * Packages that must not be in the installed tree (directly, transitively,
   * peer, optional, under an alias). No key or an empty list means the rule
   * bans nothing: this is a project list, not access control.
   */
  readonly bannedPackages?: readonly BannedPackage[];
}
