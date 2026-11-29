import type { Lockfile } from './lockfile.type';

/** The package manager's decisions on the install scripts of dependencies: those this manager version reads. */
export interface BuildSettings {
  readonly manager: Lockfile['kind'];
  /** The pnpm major version from `packageManager` or `devEngines.packageManager`; `undefined` means not pinned. */
  readonly pnpmMajor?: number;
  /** The pnpm version `X.Y` (the lower bound of the pin); `undefined` means not pinned. */
  readonly pnpmVersion?: string;
  /**
   * yarn 2+: `exec:` obeys the script setting (yarn 4.14+: runs
   * only if scripts are allowed, `enableScripts` or `built: true`); otherwise
   * `exec:` runs with any settings.
   */
  readonly execGated?: boolean;
  /**
   * yarn 2+: the scripts of the others are forbidden not by an `enableScripts: false` entry but
   * by the yarn 4.14+ default (yarn.lock of format 9+): for the hint in findings.
   */
  readonly blockedByDefault?: boolean;
  /** Allowed: a name or `name@version` (allowBuilds: true, onlyBuiltDependencies). */
  readonly allow: ReadonlySet<string>;
  /** Explicitly forbidden (allowBuilds: false, ignored-/neverBuiltDependencies). */
  readonly deny: ReadonlySet<string>;
  /**
   * Whether onlyBuiltDependencies is set: for pnpm < 10 only it forbids the others
   * (these versions do not know allowBuilds).
   */
  readonly hasOnlyBuiltDependencies: boolean;
  /** dangerouslyAllowAllBuilds: true. */
  readonly allowAll: boolean;
  /** The manager runs no dependency scripts at all (ignore-scripts / ignoreScripts). */
  readonly ignoreScripts: boolean;
  /** Files the decisions were read from (for the finding path). */
  readonly sources: readonly string[];
  /** Set keys this manager version does NOT read: `file: key` (for the hint in the finding). */
  readonly unread: readonly string[];
}
