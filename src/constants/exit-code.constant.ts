import { deepFreeze } from '../deep-freeze';

/**
 * CLI exit codes: `findings` means violations or stale allowances; `unverified`
 * means no violations, but part was not verified or an input was not read. "Not verified"
 * differs both from success and from a violation.
 */
export const EXIT_CODE = { clean: 0, findings: 1, unverified: 2 } as const;

deepFreeze(EXIT_CODE);
