import { MIN_REASON_LENGTH } from '../constants/min-reason-length.constant';
import type { AllowList } from '../types/allow-list.type';
import type { Finding } from '../types/finding.type';
import type { RuleId } from '../types/rule-id.type';
import { ReasonLength } from './reason-length';

/**
 * Allowance entries of a rule. An entry with a reason shorter than {@link MIN_REASON_LENGTH}
 * visible characters ({@link ReasonLength}) is a violation and does not count as an allowance;
 * an entry that nothing matches is "stale" (otherwise the allowance list
 * only grows and a year later allows what nobody remembers).
 * The subject is looked up only among the own keys of the allowance: the package `constructor`
 * does not find an inherited function in the list.
 */
export class AllowEntries {
  public static isAllowed(allow: AllowList | undefined, subject: string): boolean {
    return allow !== undefined && Object.hasOwn(allow, subject) && ReasonLength.isEnough(allow[subject]);
  }

  public static audit(
    rule: RuleId,
    section: string,
    allow: AllowList | undefined,
    configPath: string,
    isLive: (subject: string) => boolean,
  ): Finding[] {
    return Object.entries(allow ?? {}).flatMap(([subject, reason]): Finding[] => {
      const where = `${section}.allow["${subject}"]`;
      if (!ReasonLength.isEnough(reason)) {
        return [
          {
            rule,
            verdict: 'violation',
            path: configPath,
            subject: where,
            reason: `the reason is shorter than ${MIN_REASON_LENGTH} characters ("${String(reason).trim()}"): the allowance is not accepted`,
          },
        ];
      }
      if (!isLive(subject)) {
        return [
          {
            rule,
            verdict: 'stale',
            path: configPath,
            subject: where,
            reason: 'stale: nothing matches the allowance; remove the entry',
          },
        ];
      }
      return [];
    });
  }
}
