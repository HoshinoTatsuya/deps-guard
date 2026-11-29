/**
 * The result of a rule: `passed` means checked and clean; `failed` means violations or
 * stale allowances; `unverified` means part was not verified; `broken` means an input was not
 * read; `disabled` means the rule is disabled by the configuration with a reason.
 */
export type RuleStatus = 'passed' | 'failed' | 'unverified' | 'broken' | 'disabled';
