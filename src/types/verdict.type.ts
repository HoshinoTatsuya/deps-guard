/**
 * The verdict of a finding:
 * - `violation`: a rule violation;
 * - `stale`: an allowance entry that nothing matches anymore;
 * - `unverified`: not verified (no data); this is NOT a green result;
 * - `broken`: an input could not be read (the lockfile, the configuration, the baseline);
 * - `matured`: a freshness allowance is no longer needed, the version matured by itself. This is
 *   a warning, not a violation (exit code 0): otherwise a branch without a single
 *   commit would turn red after `minAgeDays` days on a legitimate state.
 */
export type Verdict = 'violation' | 'stale' | 'unverified' | 'broken' | 'matured';
