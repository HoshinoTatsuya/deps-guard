import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';

import { SOURCE_BUILD_HOOKS } from '../constants/source-build-hooks.constant';
import { InputUnreadableError } from '../input-unreadable.error';
import { PackageOrigin } from '../lockfile/package-origin';
import { PnpmWorkspace } from '../project/pnpm-workspace';
import { ReadBuildSettings } from '../project/read-build-settings';
import { WorkspaceDirs } from '../project/workspace-dirs';
import type { BuildSettings } from '../types/build-settings.type';
import type { Finding } from '../types/finding.type';
import type { LockedPackage } from '../types/locked-package.type';
import type { RuleContext } from '../types/rule-context.type';
import type { RuleOutcome } from '../types/rule-outcome.type';
import { AllowEntries } from './allow-entries';

/**
 * Rule 2. A tree package with preinstall/install/postinstall (or binding.gyp)
 * must have a decision: allowed (`installScripts.allow`, allowBuilds: true,
 * onlyBuiltDependencies) or explicitly forbidden (allowBuilds: false,
 * ignored-/neverBuiltDependencies). A package without a decision is a violation. A decision
 * counts only if the manager of this version reads it
 * ({@link ReadBuildSettings}).
 *
 * Plus a check that the manager configuration REALLY forbids the others:
 * pnpm 10+ forbids by default, pnpm < 10 only with onlyBuiltDependencies,
 * dangerouslyAllowAllBuilds is a violation, an unpinned pnpm version is
 * a violation (the CI behaviour is unknown). npm and yarn do not know lists:
 * forbidding the others is confirmed by `ignore-scripts` (npm: `.npmrc`, yarn:
 * `.yarnrc`) or by an `installScripts.othersBlockedBy` entry, otherwise "not verified".
 *
 * The script flag: the lockfile (pnpm v6 `requiresBuild`, npm `hasInstallScript`),
 * then the registry metadata (`versions[v].hasInstallScript`), for a local
 * directory its package.json in the repository (together with `prepare`: the manager
 * runs it for a directory and a git dependency). A git dependency always has a
 * script: `prepare` builds it on install, and the gate does not see its package.json. The installed node_modules
 * is not a source: the verdict does not depend on whether the project was installed, and
 * a package script could rewrite its own package.json. No data means "not
 * verified", not "clean".
 */
export class InstallScriptRule {
  public static readonly id = 'install-script' as const;

  public static run(context: RuleContext): RuleOutcome {
    const root = context.manifests.find((manifest) => manifest.importer === '.');
    if (!root) {
      return { findings: [], checked: 0 };
    }
    let settings: BuildSettings;
    try {
      settings = ReadBuildSettings.read(
        context.root,
        root,
        context.lock.kind,
        PnpmWorkspace.settings(context.pnpmWorkspace),
        context.lock.berryFormat,
      );
    } catch (error) {
      if (error instanceof InputUnreadableError) {
        return {
          findings: [
            {
              rule: 'install-script',
              verdict: 'broken',
              path: error.path,
              ...(error.line === undefined ? {} : { line: error.line }),
              subject: 'script settings',
              reason: error.message,
            },
          ],
          checked: 0,
        };
      }
      throw error;
    }
    const allow = context.config.installScripts?.allow;
    const findings: Finding[] = [...InstallScriptRule.settingsFindings(context, settings, root.path)];
    const unread =
      settings.unread.length > 0 ? `; not read by this version: ${settings.unread.join('; ')}` : '';
    const unknown: string[] = [];
    const seen = new Set<string>();
    const workspace = InstallScriptRule.workspaceDirs(context, root.json);
    const berry = context.lock.kind === 'yarn-berry';
    for (const pkg of context.lock.packages) {
      const id = `${pkg.name}@${pkg.version}`;
      // The pnpm self-install package: project decisions do not apply to it (see LockedPackage.packageManager).
      if (pkg.packageManager === true) {
        continue;
      }
      if (
        seen.has(id) ||
        (pkg.source.kind === 'link' &&
          !(context.lock.kind === 'npm' && InstallScriptRule.isLocalNonProject(pkg, workspace)))
      ) {
        continue;
      }
      seen.add(id);
      const exec = pkg.source.kind === 'unknown' && /^exec:/i.test(pkg.source.url ?? '');
      // yarn 2+: yarn runs `prepack` of a git dependency with any enableScripts and
      // dependenciesMeta (measured on 4.0.2–4.18.1); `exec:` too, except yarn 4.14+ (there it
      // is built only if scripts are allowed: enableScripts or built: true).
      const unconditional = berry && (pkg.source.kind === 'git' || (exec && settings.execGated !== true));
      // yarn 2+ with the others forbidden: a package outside dependenciesMeta.built: true is not built
      // (data about its script is not needed).
      if (
        berry &&
        settings.hasOnlyBuiltDependencies &&
        !unconditional &&
        !InstallScriptRule.listed(settings.allow, pkg)
      ) {
        continue;
      }
      const hasScript = InstallScriptRule.hasScript(context, pkg);
      if (hasScript === undefined) {
        unknown.push(id);
        continue;
      }
      if (!hasScript || settings.ignoreScripts || AllowEntries.isAllowed(allow, pkg.name)) {
        continue;
      }
      // A manager decision counts where the manager executes it: for yarn 2+
      // built: false does not stop `exec:` (only forbidding scripts stops it).
      if (
        !unconditional &&
        (context.lock.kind === 'pnpm' || berry) &&
        (InstallScriptRule.listed(settings.allow, pkg) ||
          (!(berry && exec) && InstallScriptRule.listed(settings.deny, pkg)))
      ) {
        continue;
      }
      findings.push({
        rule: 'install-script',
        verdict: 'violation',
        path: context.lock.path,
        ...(pkg.line === undefined ? {} : { line: pkg.line }),
        subject: id,
        reason:
          context.lock.kind === 'pnpm'
            ? `install script without a decision: allowBuilds (true to allow, false to forbid) or installScripts.allow with a reason${unread}`
            : berry && unconditional
              ? `${pkg.source.kind === 'git' ? 'prepack of a git dependency' : 'an exec: build'} is run by yarn with any enableScripts and dependenciesMeta; only installScripts.allow with a reason${unread}`
              : berry
                ? `install script without a decision: dependenciesMeta["${pkg.name}"].built in package.json (true to allow, false to forbid) or installScripts.allow with a reason${unread}`
                : 'install script of a package outside installScripts.allow',
      });
    }
    if (unknown.length > 0 && !settings.ignoreScripts) {
      findings.push({
        rule: 'install-script',
        verdict: 'unverified',
        path: context.lock.path,
        subject: `${unknown.length} packages`,
        reason: `no data about the install script (the lockfile does not store it, no registry metadata): ${InstallScriptRule.sample(unknown)}`,
      });
    }
    const names = new Set(context.lock.packages.map((pkg) => pkg.name));
    findings.push(
      ...AllowEntries.audit('install-script', 'installScripts', allow, context.configPath, (name) =>
        names.has(name),
      ),
    );
    return { findings, checked: seen.size };
  }

  private static settingsFindings(
    context: RuleContext,
    settings: BuildSettings,
    rootPath: string,
  ): Finding[] {
    const finding = (
      subject: string,
      reason: string,
      verdict: Finding['verdict'] = 'violation',
    ): Finding => ({
      rule: 'install-script',
      verdict,
      path: settings.sources[0] ?? rootPath,
      subject,
      reason,
    });
    if (settings.ignoreScripts) {
      return [];
    }
    if (settings.manager === 'yarn-berry' && settings.hasOnlyBuiltDependencies) {
      return [];
    }
    if (settings.manager !== 'pnpm') {
      const declared = context.config.installScripts?.othersBlockedBy;
      const rc =
        settings.manager === 'yarn'
          ? 'ignore-scripts true in .yarnrc'
          : settings.manager === 'yarn-berry'
            ? 'enableScripts: false in .yarnrc.yml'
            : 'ignore-scripts=true in .npmrc';
      const unread = settings.unread.length > 0 ? `; ${settings.unread.join('; ')}` : '';
      return declared !== undefined && AllowEntries.isAllowed({ declared }, 'declared')
        ? []
        : [
            finding(
              'installScripts.othersBlockedBy',
              `${settings.manager !== 'yarn-berry' ? settings.manager : settings.execGated === true ? 'yarn 4.14+ with enableScripts: true' : 'yarn 2+ (before 4.14: yarn.lock of format 8 and older, by default)'} runs the install scripts of all dependencies and cannot allow them by a list: forbidding the others is not confirmed (${rc} or installScripts.othersBlockedBy with a reason)${unread}`,
              'unverified',
            ),
          ];
    }
    if (settings.pnpmMajor === undefined) {
      return [
        {
          rule: 'install-script',
          verdict: 'violation',
          path: rootPath,
          subject: 'packageManager',
          reason:
            'the pnpm version is not pinned (packageManager or devEngines.packageManager): pnpm < 10 runs the install scripts of all dependencies',
        },
      ];
    }
    if (settings.allowAll) {
      return [finding('dangerouslyAllowAllBuilds', 'install scripts of ALL dependencies are allowed')];
    }
    if (settings.pnpmMajor < 10 && !settings.hasOnlyBuiltDependencies) {
      return [
        finding(
          'onlyBuiltDependencies',
          `pnpm ${settings.pnpmMajor} runs the install scripts of all dependencies until onlyBuiltDependencies is set (the pnpm field in package.json)`,
        ),
      ];
    }
    return [];
  }

  /** Directories of workspace projects (their scripts are code of the repository itself, not dependencies). */
  private static workspaceDirs(
    context: RuleContext,
    rootJson: Readonly<Record<string, unknown>>,
  ): Set<string> {
    const patterns = WorkspaceDirs.patterns(
      context.lock.kind,
      rootJson,
      PnpmWorkspace.settings(context.pnpmWorkspace),
    );
    const dirs = new Set(context.manifests.map((manifest) => manifest.importer));
    return new Set(
      WorkspaceDirs.match(context.lock.kind, patterns, [...dirs]).concat(dirs.has('.') ? ['.'] : []),
    );
  }

  /**
   * An npm link to a directory inside the repository that is not a workspace project (that is how
   * npm installs `file:./dep`): npm runs its scripts, including `prepare`.
   * For pnpm and yarn the scripts of a `link:` target are not run, and a `file:` directory is
   * the `directory` source.
   */
  private static isLocalNonProject(pkg: LockedPackage, workspace: ReadonlySet<string>): boolean {
    const target = posix.normalize(pkg.source.url ?? '');
    return (
      target !== '..' &&
      !target.startsWith('../') &&
      !PackageOrigin.isAbsolute(pkg.source.url ?? '') &&
      !workspace.has(target)
    );
  }

  private static hasScript(context: RuleContext, pkg: LockedPackage): boolean | undefined {
    if (pkg.source.kind === 'git') {
      return true;
    }
    // yarn 2+ `exec:` builds a package by running a script from the repository, with any script settings.
    if (pkg.source.kind === 'unknown' && /^exec:/i.test(pkg.source.url ?? '')) {
      return true;
    }
    if ((pkg.source.kind === 'directory' || pkg.source.kind === 'link') && pkg.source.url !== undefined) {
      // A local directory: its package.json is right in the repository, at the path from the lockfile.
      return InstallScriptRule.directoryScript(join(context.root, pkg.source.url.replace(/^file:/i, '')));
    }
    if (pkg.installScript !== undefined) {
      return pkg.installScript;
    }
    const versions = context.metadata.get(pkg.name)?.versions;
    const entry =
      versions !== undefined && Object.hasOwn(versions, pkg.version) ? versions[pkg.version] : undefined;
    return typeof entry?.hasInstallScript === 'boolean' ? entry.hasInstallScript : undefined;
  }

  private static directoryScript(dir: string): boolean | undefined {
    try {
      const scripts =
        (
          JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8').replace(/^\uFEFF/, '')) as {
            scripts?: Record<string, unknown>;
          }
        ).scripts ?? {};
      return (
        SOURCE_BUILD_HOOKS.some(
          (hook) => Object.hasOwn(scripts, hook) && typeof scripts[hook] === 'string',
        ) || existsSync(join(dir, 'binding.gyp'))
      );
    } catch {
      return undefined;
    }
  }

  /** A decision entry: the whole name or `name@version[ || version]`. */
  private static listed(entries: ReadonlySet<string>, pkg: LockedPackage): boolean {
    if (entries.has(pkg.name)) {
      return true;
    }
    for (const entry of entries) {
      if (entry.startsWith(`${pkg.name}@`)) {
        const versions = entry.slice(pkg.name.length + 1).split(/\s*\|\|\s*/);
        if (versions.includes(pkg.version)) {
          return true;
        }
      }
    }
    return false;
  }

  private static sample(ids: readonly string[]): string {
    const shown = ids.slice(0, 10).join(', ');
    return ids.length > 10 ? `${shown} and ${ids.length - 10} more` : shown;
  }
}
