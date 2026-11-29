import type { RuleId } from './rule-id.type';
import type { RuleStatus } from './rule-status.type';

/** The result of one rule in the report. */
export interface RuleSummary {
  readonly rule: RuleId;
  readonly title: string;
  readonly status: RuleStatus;
  /** How many subjects the rule examined (that the sample did not degenerate is visible by the number). */
  readonly checked: number;
  /** For `disabled`, the reason from the configuration. */
  readonly disabledReason?: string;
}
