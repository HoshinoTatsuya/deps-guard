import type { Finding } from './finding.type';
import type { RuleSummary } from './rule-summary.type';

/** The check report: findings and the result of every rule. */
export interface CheckReport {
  readonly tool: { readonly name: string; readonly version: string };
  readonly root: string;
  readonly lockfile?: string;
  /** The reference time of the check (ISO): the age of versions counts from it. */
  readonly now?: string;
  /** Report warnings (they do not change the exit code). */
  readonly warnings?: readonly string[];
  readonly rules: readonly RuleSummary[];
  readonly findings: readonly Finding[];
}
