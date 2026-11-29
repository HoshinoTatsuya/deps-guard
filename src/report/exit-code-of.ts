import { EXIT_CODE } from '../constants/exit-code.constant';
import type { CheckReport } from '../types/check-report.type';

/**
 * The exit code by the report: violations or stale allowances give 1; otherwise something
 * not verified or not read gives 2; otherwise 0 (a matured freshness allowance is a
 * warning and does not change the code). "Not verified" is not a success.
 */
export class ExitCodeOf {
  public static report(report: CheckReport): number {
    if (report.findings.some((finding) => finding.verdict === 'violation' || finding.verdict === 'stale')) {
      return EXIT_CODE.findings;
    }
    return report.findings.some((finding) => finding.verdict !== 'matured') ||
      report.rules.some((rule) => rule.status === 'broken')
      ? EXIT_CODE.unverified
      : EXIT_CODE.clean;
  }
}
