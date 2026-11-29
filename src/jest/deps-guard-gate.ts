import { describe, expect, it } from '@jest/globals';

import { RunCheck } from '../check/run-check';
import { RenderReport } from '../report/render-report';
import type { CheckOptions } from '../types/check-options.type';

/**
 * The supply gate in a jest suite: a `describe` with one `it` per rule. The findings
 * of a rule are in the failed test message; "not verified" and "not read" are
 * a red test too. A rule disabled by the configuration is an `it.skip` with the reason in its
 * name: the report shows what was not checked and why.
 */
export function depsGuardGate(options: CheckOptions & { readonly title?: string }): void {
  describe(options.title ?? 'deps-guard: dependency supply chain', () => {
    const report = RunCheck.run(options);
    for (const summary of report.rules) {
      if (summary.status === 'disabled') {
        it.skip(`${summary.rule} [disabled: ${summary.disabledReason ?? ''}]`, () => undefined);
        continue;
      }
      it(`${summary.rule}: ${summary.title}`, () => {
        const own = report.findings.filter((finding) => finding.rule === summary.rule);
        expect(own.map((finding) => RenderReport.line(finding))).toEqual([]);
        expect(summary.status).toBe('passed');
      });
    }
  });
}
