import { DependencyChains } from '../graph/dependency-chains';
import type { DependencyChain } from '../types/dependency-chain.type';
import type { Finding } from '../types/finding.type';
import type { LockedPackage } from '../types/locked-package.type';
import type { RuleContext } from '../types/rule-context.type';
import type { RuleOutcome } from '../types/rule-outcome.type';

/**
 * Rule 8. The installed tree (by the lockfile) has no packages from the
 * `bannedPackages` list: neither direct, nor transitive, nor peer installed
 * by the manager itself (pnpm, npm 7+), nor optional, nor under an alias: the
 * real package name is judged (`db: npm:x@…` is the package `x`). A peer that is declared and not
 * installed is not in the tree and is not a violation. The finding names the
 * chains from the direct dependencies of the projects to the package: what exactly to remove.
 *
 * An empty list means the rule bans nothing: that is a project decision, not
 * access control. A broken list entry is a configuration refusal (`LoadConfig`).
 */
export class BannedPackageRule {
  public static readonly id = 'banned-package' as const;

  /** How many chains to name in the finding; the rest as a number. */
  public static readonly CHAINS_SHOWN = 5;

  public static run(context: RuleContext): RuleOutcome {
    const banned = new Map((context.config.bannedPackages ?? []).map((entry) => [entry.name, entry.reason]));
    if (banned.size === 0) {
      return { findings: [], checked: 0 };
    }
    const byKey = new Map(context.lock.packages.map((pkg) => [pkg.key, pkg]));
    let chains: DependencyChains | undefined;
    const findings: Finding[] = [];
    for (const pkg of context.lock.packages) {
      const reason = banned.get(pkg.name);
      if (reason === undefined) {
        continue;
      }
      chains ??= DependencyChains.of(context.lock, context.manifests);
      findings.push({
        rule: 'banned-package',
        verdict: 'violation',
        path: context.lock.path,
        ...(pkg.line === undefined ? {} : { line: pkg.line }),
        subject: `${pkg.name}@${pkg.version}`,
        reason: `banned package in the tree (${reason}); ${BannedPackageRule.describe(
          chains.chainsTo(pkg.key),
          byKey,
        )}`,
      });
    }
    return { findings, checked: context.lock.packages.length };
  }

  private static describe(
    chains: readonly DependencyChain[],
    byKey: ReadonlyMap<string, LockedPackage>,
  ): string {
    if (chains.length === 0) {
      return 'no direct dependency leads to it by the lockfile entries: an entry without an owner, the package is installed anyway';
    }
    const shown = chains.slice(0, BannedPackageRule.CHAINS_SHOWN).map((chain) => {
      const where = chain.root.importer === '.' ? 'package.json' : `${chain.root.importer}/package.json`;
      const steps = chain.keys.map((key) => {
        const pkg = byKey.get(key);
        return pkg === undefined ? key : `${pkg.name}@${pkg.version}`;
      });
      return `${where} ${chain.root.field}.${chain.root.name}: ${steps.join(' → ')}`;
    });
    const rest = chains.length - shown.length;
    return `chains: ${shown.join('; ')}${rest > 0 ? `; and ${rest} more` : ''}`;
  }
}
