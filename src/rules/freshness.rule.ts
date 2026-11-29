import type { Finding } from '../types/finding.type';
import type { RuleContext } from '../types/rule-context.type';
import type { RuleOutcome } from '../types/rule-outcome.type';
import { valueText } from '../value-text';
import { AllowEntries } from './allow-entries';

/**
 * Rule 5. A registry version was published no later than `freshness.minAgeDays`
 * (7 by default) days ago: a malicious version is usually removed from the registry within
 * hours to days, and the threshold does not let it reach CI. The date comes from the metadata (a cache in
 * the repository or passed by the caller). No date means "not verified", not
 * green. A date in the future is a violation: the cache cannot be trusted.
 *
 * The allowance is `name@version` with a reason; once the version has "matured", the allowance is no longer
 * needed: the `matured` verdict, a warning without changing the exit code (the version
 * matures by itself, without a commit; a red colour on a legitimate state would be turned off).
 * An allowance for a version that is not in the lockfile is "stale". For a version without a date
 * the allowance does not become stale: whether it matured is unknown.
 * git, file and other non-registry packages have no publish date: they are
 * judged by the source rule.
 */
export class FreshnessRule {
  public static readonly id = 'freshness' as const;

  public static readonly DEFAULT_MIN_AGE_DAYS = 7;

  private static readonly DAY_MS = 24 * 60 * 60 * 1000;

  public static run(context: RuleContext): RuleOutcome {
    const section = context.config.freshness;
    const minAge = section?.minAgeDays ?? FreshnessRule.DEFAULT_MIN_AGE_DAYS;
    const now = context.now.getTime();
    const findings: Finding[] = [];
    const unknown: string[] = [];
    const fresh = new Set<string>();
    const matured = new Set<string>();
    // An allowance for a version without a date is not "stale": there is nothing to check it with, it is "not verified", not "remove".
    const undated = new Set<string>();
    const seen = new Set<string>();
    for (const pkg of context.lock.packages) {
      const id = `${pkg.name}@${pkg.version}`;
      if (seen.has(id) || (pkg.source.kind !== 'registry-default' && pkg.source.kind !== 'tarball')) {
        continue;
      }
      seen.add(id);
      const time = context.metadata.get(pkg.name)?.time;
      const stamp = time !== undefined && Object.hasOwn(time, pkg.version) ? time[pkg.version] : undefined;
      const published = typeof stamp === 'string' ? Date.parse(stamp) : Number.NaN;
      if (typeof stamp !== 'string' || Number.isNaN(published)) {
        undated.add(id);
        unknown.push(stamp === undefined ? id : `${id} (date "${valueText(stamp)}" not parsed)`);
        continue;
      }
      const place = {
        path: context.lock.path,
        ...(pkg.line === undefined ? {} : { line: pkg.line }),
        subject: id,
      };
      if (published > now + FreshnessRule.DAY_MS) {
        findings.push({
          rule: 'freshness',
          verdict: 'violation',
          ...place,
          reason: `publish date ${stamp} is in the future: the metadata cannot be trusted`,
        });
        continue;
      }
      const ageDays = (now - published) / FreshnessRule.DAY_MS;
      if (ageDays >= minAge) {
        matured.add(id);
        continue;
      }
      fresh.add(id);
      if (!AllowEntries.isAllowed(section?.allow, id)) {
        findings.push({
          rule: 'freshness',
          verdict: 'violation',
          ...place,
          reason: `published ${Math.max(0, ageDays).toFixed(1)} days ago, younger than the threshold of ${minAge} days`,
        });
      }
    }
    if (unknown.length > 0) {
      findings.push({
        rule: 'freshness',
        verdict: 'unverified',
        path: section?.metadataFile ?? context.configPath,
        subject: `${unknown.length} versions`,
        reason: `no publish date in the metadata (freshness.metadataFile, deps-guard metadata): ${unknown.slice(0, 10).join(', ')}${unknown.length > 10 ? ` and ${unknown.length - 10} more` : ''}`,
      });
    }
    findings.push(
      ...AllowEntries.audit(
        'freshness',
        'freshness',
        section?.allow,
        context.configPath,
        (id) => fresh.has(id) || undated.has(id) || matured.has(id),
      ),
    );
    for (const id of Object.keys(section?.allow ?? {})) {
      if (matured.has(id) && !fresh.has(id) && AllowEntries.isAllowed(section?.allow, id)) {
        findings.push({
          rule: 'freshness',
          verdict: 'matured',
          path: context.configPath,
          subject: `freshness.allow["${id}"]`,
          reason: `the version is older than the threshold of ${minAge} days: the allowance is no longer needed; remove the entry`,
        });
      }
    }
    return { findings, checked: seen.size };
  }
}
