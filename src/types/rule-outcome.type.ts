import type { Finding } from './finding.type';

/** A rule result: findings and the size of the examined sample. */
export interface RuleOutcome {
  readonly findings: readonly Finding[];
  readonly checked: number;
}
