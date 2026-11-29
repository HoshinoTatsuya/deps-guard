import { RuleContextOf } from '../testing/rule-context-of';
import type { PackageMetadata } from '../types/package-metadata.type';
import { FreshnessRule } from './freshness.rule';

const REASON = 'a vulnerability fix, waiting a week costs more than the risk';
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number): string => new Date(RuleContextOf.NOW.getTime() - days * DAY).toISOString();

const metadata = (entries: Record<string, string>): Map<string, PackageMetadata> =>
  new Map(Object.entries(entries).map(([name, stamp]) => [name, { time: { '1.0.0': stamp } }]));

describe('FreshnessRule', () => {
  it('old ones have no findings; younger than the threshold is a violation; an allowance lifts it; a date in the future is a violation; without a date, not verified', () => {
    const outcome = FreshnessRule.run(
      RuleContextOf.make({
        lock: RuleContextOf.lock(
          ['old', 'fresh', 'allowed', 'future', 'nodate', 'baddate']
            .map((name) => RuleContextOf.pkg(name, '1.0.0'))
            .concat([
              RuleContextOf.pkg('gitdep', '1.0.0', {
                kind: 'git',
                url: 'https://g/x',
                commit: 'a'.repeat(40),
              }),
            ]),
        ),
        metadata: metadata({
          old: ago(30),
          fresh: ago(2),
          allowed: ago(1),
          future: ago(-3),
          baddate: 'yesterday',
        }),
        config: { freshness: { allow: { 'allowed@1.0.0': REASON } } },
      }),
    );
    expect(outcome.findings.map((finding) => [finding.verdict, finding.subject])).toEqual([
      ['violation', 'fresh@1.0.0'],
      ['violation', 'future@1.0.0'],
      ['unverified', '2 versions'],
    ]);
    expect(outcome.findings[1]?.reason).toContain('in the future');
    expect(outcome.findings[2]?.reason).toContain('baddate@1.0.0 (date "yesterday" not parsed)');
    expect(outcome.checked).toBe(6);
  });

  it('the threshold boundary: exactly minAgeDays is allowed, a minute younger is not', () => {
    const run = (stamp: string): number =>
      FreshnessRule.run(
        RuleContextOf.make({
          lock: RuleContextOf.lock([RuleContextOf.pkg('edge', '1.0.0')]),
          metadata: metadata({ edge: stamp }),
          config: { freshness: { minAgeDays: 3 } },
        }),
      ).findings.length;
    expect(run(ago(3))).toBe(0);
    expect(run(new Date(RuleContextOf.NOW.getTime() - 3 * DAY + 60_000).toISOString())).toBe(1);
  });

  it('a date in the future is a violation even with a version allowance: the cache cannot be trusted', () => {
    const outcome = FreshnessRule.run(
      RuleContextOf.make({
        lock: RuleContextOf.lock([RuleContextOf.pkg('future', '1.0.0')]),
        metadata: metadata({ future: ago(-3) }),
        config: { freshness: { allow: { 'future@1.0.0': REASON } } },
      }),
    );
    expect(outcome.findings.map((finding) => [finding.verdict, finding.subject])).toEqual([
      ['violation', 'future@1.0.0'],
      ['stale', 'freshness.allow["future@1.0.0"]'],
    ]);
  });

  it('the default threshold is 7 days', () => {
    const run = (days: number): number =>
      FreshnessRule.run(
        RuleContextOf.make({
          lock: RuleContextOf.lock([RuleContextOf.pkg('p', '1.0.0')]),
          metadata: metadata({ p: ago(days) }),
        }),
      ).findings.length;
    expect([run(6.9), run(7)]).toEqual([1, 0]);
  });

  it('an allowance for a matured version is "matured" (a warning), for a missing one stale', () => {
    const outcome = FreshnessRule.run(
      RuleContextOf.make({
        lock: RuleContextOf.lock([RuleContextOf.pkg('p', '1.0.0')]),
        metadata: metadata({ p: ago(40) }),
        config: { freshness: { allow: { 'p@1.0.0': REASON, 'q@2.0.0': REASON } } },
      }),
    );
    expect(outcome.findings.map((finding) => [finding.verdict, finding.subject])).toEqual([
      ['stale', 'freshness.allow["q@2.0.0"]'],
      ['matured', 'freshness.allow["p@1.0.0"]'],
    ]);
  });

  it('an allowance for a version without a date is "not verified" in one finding, not "stale"; for a matured one "matured"', () => {
    const outcome = FreshnessRule.run(
      RuleContextOf.make({
        lock: RuleContextOf.lock([RuleContextOf.pkg('nodate', '1.0.0'), RuleContextOf.pkg('old', '1.0.0')]),
        metadata: metadata({ old: ago(30) }),
        config: { freshness: { allow: { 'nodate@1.0.0': REASON, 'old@1.0.0': REASON } } },
      }),
    );
    expect(outcome.findings.map((finding) => [finding.verdict, finding.subject])).toEqual([
      ['unverified', '1 versions'],
      ['matured', 'freshness.allow["old@1.0.0"]'],
    ]);
  });

  it('a version named like an Object.prototype property has no date, not a function instead of a date', () => {
    const outcome = FreshnessRule.run(
      RuleContextOf.make({
        lock: RuleContextOf.lock([RuleContextOf.pkg('odd', 'constructor')]),
        metadata: new Map([['odd', { time: {} }]]),
      }),
    );
    expect(outcome.findings.map((finding) => finding.reason)).toEqual([
      expect.stringMatching(/odd@constructor$/),
    ]);
  });
});
