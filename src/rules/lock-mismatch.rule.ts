import { posix } from 'node:path';

import { ParseYarnBerryLock } from '../lockfile/parse-yarn-berry-lock';
import { ConfigDependencies } from '../project/config-dependencies';
import { DirectDependencies } from '../project/direct-dependencies';
import { PnpmCatalog } from '../project/pnpm-catalog';
import { PnpmWorkspace } from '../project/pnpm-workspace';
import type { DirectDependency } from '../types/direct-dependency.type';
import type { Finding } from '../types/finding.type';
import type { Lockfile } from '../types/lockfile.type';
import type { RuleContext } from '../types/rule-context.type';
import type { RuleOutcome } from '../types/rule-outcome.type';

/**
 * Rule 6 (the second half). package.json and the lockfile agree: every
 * direct dependency is written in the lockfile with the same specifier and in the same
 * field, the lockfile has no direct dependencies that package.json does not have, and
 * every written direct dependency points to a package the
 * lockfile has. A divergence means something other than what was checked gets installed:
 * `--frozen-lockfile` fails, and `install` without it re-resolves the tree past the gate.
 *
 * What the manager writes differently from package.json also counts as agreeing:
 * a specifier from the `overrides` of a pnpm lockfile, `link:` links with
 * `excludeLinksFromLockfile`, a dependency declared in two fields (the manager
 * writes it into one of them), for yarn 1 a dependency on a workspace package (yarn
 * does not write it into yarn.lock; the match of the range with the package version is checked by
 * yarn itself with `--frozen-lockfile`).
 */
export class LockMismatchRule {
  public static readonly id = 'lock-mismatch' as const;

  public static run(context: RuleContext): RuleOutcome {
    const findings: Finding[] = [];
    let checked = 0;
    const lock = context.lock;
    const violation = (subject: string, reason: string, path: string, line?: number): void => {
      findings.push({
        rule: 'lock-mismatch',
        verdict: 'violation',
        path,
        ...(line === undefined ? {} : { line }),
        subject,
        reason,
      });
    };
    const workspaceNames = new Set(
      context.manifests.map((manifest) => manifest.json.name).filter((name) => typeof name === 'string'),
    );
    for (const manifest of context.manifests) {
      const declared = new Map<string, DirectDependency[]>();
      for (const dep of DirectDependencies.of(manifest)) {
        declared.set(dep.name, [...(declared.get(dep.name) ?? []), dep]);
      }
      if (!lock.importers) {
        for (const [name, deps] of declared) {
          checked += 1;
          const first = deps[0] as DirectDependency;
          if (
            !deps.some((dep) => lock.selectors?.has(`${name}@${dep.specifier}`)) &&
            !workspaceNames.has(name)
          ) {
            violation(
              name,
              `${lock.path} has no entry "${name}@${first.specifier}": the lockfile is stale`,
              manifest.path,
              first.line,
            );
          }
        }
        continue;
      }
      const locked = Object.hasOwn(lock.importers, manifest.importer)
        ? lock.importers[manifest.importer]
        : undefined;
      // pnpm v6 does not write a root without dependencies into importers; a workspace project is always written.
      if (locked === undefined && manifest.importer !== '.') {
        checked += 1;
        violation(
          manifest.importer,
          `project ${manifest.importer} (${manifest.path}) is not in ${lock.path}: the lockfile is stale`,
          manifest.path,
        );
      }
      for (const [name, deps] of declared) {
        checked += 1;
        const first = deps[0] as DirectDependency;
        const entry = locked !== undefined && Object.hasOwn(locked, name) ? locked[name] : undefined;
        if (!entry) {
          if (!(lock.linksOmitted && deps.every((dep) => /^link:/i.test(dep.specifier)))) {
            violation(
              name,
              `${first.field}: "${first.specifier}" is not in ${lock.path} (project ${manifest.importer}): the lockfile is stale`,
              manifest.path,
              first.line,
            );
          }
          continue;
        }
        // yarn 2+ writes direct dependencies as one list: the field is not compared.
        const same = lock.directFieldsMerged ? deps[0] : deps.find((dep) => dep.field === entry.field);
        if (!same) {
          violation(
            name,
            `field differs: package.json ${deps.map((dep) => dep.field).join(', ')}, ${lock.path} ${entry.field}`,
            manifest.path,
            first.line,
          );
        } else if (
          !deps.some((dep) => LockMismatchRule.sameAsLocked(lock, dep.specifier, entry.specifier)) &&
          !LockMismatchRule.overridden(lock, name, entry.specifier)
        ) {
          violation(
            name,
            `specifier differs: package.json "${same.specifier}", ${lock.path} "${entry.specifier}"`,
            manifest.path,
            same.line,
          );
        }
      }
      for (const [name, entry] of Object.entries(locked ?? {})) {
        if (!declared.has(name)) {
          checked += 1;
          violation(
            name,
            `present in ${lock.path} (project ${manifest.importer}), absent in ${manifest.path}`,
            lock.path,
            entry.line,
          );
        }
      }
    }
    const rootJson = context.manifests.find((manifest) => manifest.importer === '.')?.json ?? {};
    for (const dangling of lock.dangling ?? []) {
      if (
        LockMismatchRule.resolvedByBerryResolutions(lock, rootJson, dangling.name, dangling.version) ||
        LockMismatchRule.resolvedByBerryCatalog(context, dangling.name, dangling.version)
      ) {
        continue;
      }
      checked += 1;
      violation(
        dangling.name,
        `project ${dangling.importer}: a direct dependency points to "${dangling.version}", but ${lock.path} has no such package — the tree is not verified`,
        lock.path,
        dangling.line,
      );
    }
    checked += LockMismatchRule.configDependencies(context, violation);
    checked += LockMismatchRule.pnpmCatalogs(context, violation);
    return { findings, checked };
  }

  /**
   * A package.json specifier is written in the lockfile: as is, and for yarn 2+ also
   * in the descriptor form (`^1.0.0` → `npm:^1.0.0`).
   */
  private static sameAsLocked(lock: Lockfile, declared: string, locked: string): boolean {
    return (
      declared === locked ||
      (lock.kind === 'yarn-berry' && ParseYarnBerryLock.descriptorRange(declared) === locked)
    );
  }

  /**
   * yarn 2+: a direct dependency that `resolutions` of the root package.json
   * (the key `name` or `name@range`) replaces with a descriptor written in the
   * lockfile is not dangling (that is how yarn writes `patch:` from resolutions).
   */
  private static resolvedByBerryResolutions(
    lock: Lockfile,
    rootJson: Readonly<Record<string, unknown>>,
    name: string,
    range: string,
  ): boolean {
    const resolutions = rootJson.resolutions;
    if (lock.kind !== 'yarn-berry' || typeof resolutions !== 'object' || resolutions === null) {
      return false;
    }
    const table = resolutions as Record<string, unknown>;
    const value = [`${name}@${range}`, name]
      .map((key) => (Object.hasOwn(table, key) ? table[key] : undefined))
      .find((entry) => typeof entry === 'string') as string | undefined;
    return (
      value !== undefined &&
      (lock.selectors?.has(`${name}@${value}`) === true ||
        lock.selectors?.has(`${name}@${ParseYarnBerryLock.descriptorRange(value)}`) === true)
    );
  }

  /**
   * yarn 4.10+: a direct dependency `catalog:[name]` is written in the project as in
   * package.json, and the package under the descriptor of the range from the
   * `.yarnrc.yml` catalog (`catalog:` → `npm:^1.0.0`). No entry in the catalog or
   * no descriptor in the lockfile means dangling.
   */
  private static resolvedByBerryCatalog(context: RuleContext, name: string, specifier: string): boolean {
    const lock = context.lock;
    const catalogs = context.catalogs;
    if (lock.kind !== 'yarn-berry' || catalogs === undefined) {
      return false;
    }
    const range = PnpmCatalog.lookup(catalogs.settings, name, specifier, catalogs.file)?.range;
    return (
      range !== undefined &&
      (lock.selectors?.has(`${name}@${range}`) === true ||
        lock.selectors?.has(`${name}@${ParseYarnBerryLock.descriptorRange(range)}`) === true)
    );
  }

  /** The lockfile specifier is an override from pnpm `overrides` for this dependency. */
  private static overridden(lock: Lockfile, name: string, specifier: string): boolean {
    return Object.entries(lock.overrides ?? {}).some(
      ([selector, value]) =>
        (selector === name || (selector.startsWith(`${name}@`) && !selector.includes('>'))) &&
        LockMismatchRule.sameSpecifier(value, specifier),
    );
  }

  /** Equal, or the `file:`/`link:` paths are equal after normalisation (`file:./x` and `file:x`). */
  private static sameSpecifier(a: string, b: string): boolean {
    const path = /^(file|link):(.*)$/i;
    const left = path.exec(a);
    const right = path.exec(b);
    return (
      a === b ||
      (left !== null &&
        right !== null &&
        (left[1] as string).toLowerCase() === (right[1] as string).toLowerCase() &&
        posix.normalize(left[2] as string) === posix.normalize(right[2] as string))
    );
  }

  /** Config dependencies of pnpm-workspace.yaml and of the lockfile: the same names and versions. */
  /**
   * pnpm 9.5+: a direct dependency `catalog:[name]` is resolved by the catalog range
   * written in the lockfile (`catalogs.<name>.<package>.specifier`). The pnpm-workspace.yaml
   * catalog changed without a reinstall: `pnpm install
   * --frozen-lockfile` refuses (ERR_PNPM_LOCKFILE_CONFIG_MISMATCH), and an ordinary
   * install re-resolves the tree past what was checked: comparing `catalog:` with `catalog:`
   * in importers does not see this. No entry in the catalog is the business of floating-range.
   */
  private static pnpmCatalogs(
    context: RuleContext,
    violation: (subject: string, reason: string, path: string, line?: number) => void,
  ): number {
    const catalogs = context.catalogs;
    if (context.lock.kind !== 'pnpm' || catalogs === undefined) {
      return 0;
    }
    const locked = context.lock.catalogs ?? {};
    let checked = 0;
    for (const manifest of context.manifests) {
      for (const dep of DirectDependencies.of(manifest)) {
        const found = PnpmCatalog.lookup(catalogs.settings, dep.name, dep.specifier, catalogs.file);
        if (found?.range === undefined) {
          continue;
        }
        checked += 1;
        const catalogName =
          dep.specifier
            .trim()
            .replace(/^catalog:/i, '')
            .trim() || 'default';
        const table = Object.hasOwn(locked, catalogName) ? locked[catalogName] : undefined;
        const entry = table !== undefined && Object.hasOwn(table, dep.name) ? table[dep.name] : undefined;
        if (entry?.specifier !== found.range) {
          violation(
            dep.name,
            `catalog ${catalogs.file} ${found.label}, in ${context.lock.path} catalogs.${catalogName} ${entry === undefined ? '— no entry' : `"${entry.specifier}"`}: the lockfile is stale`,
            manifest.path,
            dep.line,
          );
        }
      }
    }
    return checked;
  }

  private static configDependencies(
    context: RuleContext,
    violation: (subject: string, reason: string, path: string, line?: number) => void,
  ): number {
    if (context.lock.kind !== 'pnpm') {
      return 0;
    }
    const declared = ConfigDependencies.of(context.pnpmWorkspace);
    const locked = context.lock.configDependencies ?? {};
    let checked = 0;
    for (const config of declared) {
      checked += 1;
      const version = config.specifier.replace(/\+.*$/, '');
      const entry = Object.hasOwn(locked, config.name) ? locked[config.name] : undefined;
      if (entry === undefined) {
        violation(
          config.name,
          `configDependencies: "${version}" is not in ${context.lock.path}: the lockfile is stale`,
          PnpmWorkspace.FILE,
          config.line,
        );
      } else if (entry.specifier !== version) {
        violation(
          config.name,
          `config dependency differs: ${PnpmWorkspace.FILE} "${version}", ${context.lock.path} "${entry.specifier}"`,
          PnpmWorkspace.FILE,
          config.line,
        );
      }
    }
    const names = new Set(declared.map((config) => config.name));
    for (const [name, entry] of Object.entries(locked)) {
      if (!names.has(name)) {
        checked += 1;
        violation(
          name,
          `config dependency present in ${context.lock.path}, absent in ${PnpmWorkspace.FILE}`,
          context.lock.path,
          entry.line,
        );
      }
    }
    return checked;
  }
}
