import type { RuleId } from './rule-id.type';
import type { Verdict } from './verdict.type';

/** A rule finding: verdict, path (relative to the project root), subject and reason. */
export interface Finding {
  readonly rule: RuleId;
  readonly verdict: Verdict;
  /** The file the finding refers to, relative to the project root. */
  readonly path: string;
  /** The line in the file (from 1), if known. */
  readonly line?: number;
  /** The subject: a package `name@version`, a dependency name, a configuration key. */
  readonly subject: string;
  readonly reason: string;
}
