/**
 * Where the package manager takes a package from:
 * - `registry-default`: the install registry (the lockfile has no URL);
 * - `tarball`: an archive by an http(s) URL;
 * - `git`, `file` (a local archive), `directory`, `link`: not from a registry;
 * - `bundled`: inside the archive of another package (npm `bundleDependencies`):
 *   it has no URL and integrity of its own, the parent's integrity covers them;
 * - `unknown`: the entry form was not recognised (that is a violation, not a skip).
 */
export interface PackageSource {
  readonly kind:
    | 'registry-default'
    | 'tarball'
    | 'git'
    | 'file'
    | 'directory'
    | 'link'
    | 'bundled'
    | 'unknown';
  readonly url?: string;
  /** For git: the pinned commit. */
  readonly commit?: string;
}
