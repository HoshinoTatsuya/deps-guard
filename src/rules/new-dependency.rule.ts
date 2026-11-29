import { BaselineFile } from '../baseline/baseline-file';
import { InputUnreadableError } from '../input-unreadable.error';
import { ReadLockfile } from '../lockfile/read-lockfile';
import { ConfigDependencies } from '../project/config-dependencies';
import { DependencyIdentity } from '../project/dependency-identity';
import { DirectDependencies } from '../project/direct-dependencies';
import { PnpmWorkspace } from '../project/pnpm-workspace';
import { ReadManifests } from '../project/read-manifests';
import { WorkspaceDirs } from '../project/workspace-dirs';
import { YarnToolchain } from '../project/yarn-toolchain';
import { YarnrcYml } from '../project/yarnrc-yml';
import type { Finding } from '../types/finding.type';
import type { RuleContext } from '../types/rule-context.type';
import type { RuleOutcome } from '../types/rule-outcome.type';
import type { YamlDocument } from '../types/yaml-document.type';
import type { YamlObject } from '../types/yaml-object.type';
import { AllowEntries } from './allow-entries';

/**
 * Rule 1. A direct dependency that is not in the base (a git revision or a baseline
 * file) is allowed only with a reason entry in `newDependencies.allow`.
 *
 * A dependency is the real package and its source, not a package.json key
 * ({@link DependencyIdentity}): an `npm:` alias under an old key
 * (`aa-lib: npm:bb-lib@1.0.0`) is a new dependency `bb-lib`; a change of the source
 * under an old key (an archive URL, git, a path) is a new dependency
 * `aa-lib@<source>`, and the allowance is written under that identity.
 * pnpm config dependencies (pnpm runs their code before installation) are direct too.
 *
 * The base covers the whole repository: moving a dependency between workspace packages
 * (and renaming a package) brings no new code into the repository. The base projects
 * are the projects of its lockfile and the directories by its workspace patterns, not the paths
 * of the current package.json files. An allowance for a dependency removed everywhere is "stale".
 */
export class NewDependencyRule {
  public static readonly id = 'new-dependency' as const;

  public static run(context: RuleContext): RuleOutcome {
    const section = context.config.newDependencies;
    const settings = context.catalogs?.settings ?? PnpmWorkspace.settings(context.pnpmWorkspace);
    const current = context.manifests.flatMap((manifest) =>
      DirectDependencies.of(manifest).map((dep) => ({
        name: DependencyIdentity.of(dep.name, dep.specifier, manifest.importer, settings),
        path: manifest.path,
        line: dep.line,
        what:
          dep.name === dep.target
            ? `${dep.field}: ${dep.specifier}`
            : `${dep.field}: ${dep.name} → ${dep.specifier}`,
      })),
    );
    if (context.lock.kind === 'pnpm') {
      for (const config of ConfigDependencies.of(context.pnpmWorkspace)) {
        current.push({
          name: config.name,
          path: PnpmWorkspace.FILE,
          line: config.line,
          what: `configDependencies: ${config.specifier.replace(/\+.*$/, '')} — the code runs before installation`,
        });
      }
    }
    if (context.lock.kind === 'yarn-berry') {
      for (const entry of YarnToolchain.onDisk(context.root)) {
        current.push({ name: entry.name, path: YarnToolchain.FILE, line: entry.line, what: entry.what });
      }
    }
    const names = new Set(current.map((dep) => dep.name));
    const audit = AllowEntries.audit(
      'new-dependency',
      'newDependencies',
      section?.allow,
      context.configPath,
      (subject) => names.has(subject),
    );
    const base = NewDependencyRule.baseNames(context);
    if (base instanceof Error || base === undefined) {
      const notChecked: Finding = {
        rule: 'new-dependency',
        verdict: base === undefined ? 'unverified' : 'broken',
        path: context.configPath,
        subject: 'newDependencies.baseline',
        reason:
          base === undefined
            ? 'no base set (newDependencies.baseline or --base): new dependencies are not verified'
            : base.message,
      };
      return { findings: [...audit, notChecked], checked: 0 };
    }
    const reported = new Set<string>();
    const findings: Finding[] = [];
    for (const dep of current) {
      if (base.has(dep.name) || reported.has(dep.name)) {
        continue;
      }
      reported.add(dep.name);
      if (!AllowEntries.isAllowed(section?.allow, dep.name)) {
        findings.push({
          rule: 'new-dependency',
          verdict: 'violation',
          path: dep.path,
          ...(dep.line === undefined ? {} : { line: dep.line }),
          subject: dep.name,
          reason: `new direct dependency (${dep.what}) without a reason entry in newDependencies.allow`,
        });
      }
    }
    return { findings: [...findings, ...audit], checked: current.length };
  }

  /** Names of the direct dependencies of the base: `undefined` means no base set; Error means not read. */
  private static baseNames(context: RuleContext): Set<string> | Error | undefined {
    const baseline = context.config.newDependencies?.baseline;
    const ref = context.baseRef ?? (baseline && 'gitRef' in baseline ? baseline.gitRef : undefined);
    try {
      if (ref !== undefined) {
        return NewDependencyRule.gitNames(context, ref);
      }
      return baseline && 'file' in baseline ? BaselineFile.read(context.root, baseline.file) : undefined;
    } catch (error) {
      return error as Error;
    }
  }

  private static gitNames(context: RuleContext, ref: string): Set<string> {
    const kind = context.lock.kind;
    const importers = new Set(context.manifests.map((manifest) => manifest.importer));
    const baseLock = context.gitShow(ref, context.lock.path);
    if (baseLock !== undefined) {
      try {
        for (const importer of Object.keys(ReadLockfile.parse(context.lock.path, baseLock).importers ?? {})) {
          importers.add(importer);
        }
      } catch (error) {
        // A base lockfile that cannot be read does not narrow the base: projects are taken from the workspace patterns.
        if (!(error instanceof InputUnreadableError)) {
          throw error;
        }
      }
    }
    const rootText = context.gitShow(ref, 'package.json');
    const rootJson =
      rootText === undefined ? {} : ReadManifests.fromText('.', `${ref}:package.json`, rootText).json;
    const workspaceText = kind === 'pnpm' ? context.gitShow(ref, PnpmWorkspace.FILE) : undefined;
    const workspace: YamlDocument | undefined =
      workspaceText === undefined
        ? undefined
        : PnpmWorkspace.parse(workspaceText, `${ref}:${PnpmWorkspace.FILE}`);
    const patterns = WorkspaceDirs.patterns(kind, rootJson, PnpmWorkspace.settings(workspace), {
      manifest: `${ref}:package.json`,
      workspace: `${ref}:${PnpmWorkspace.FILE}`,
    });
    if (patterns.length > 0) {
      for (const dir of WorkspaceDirs.match(kind, patterns, WorkspaceDirs.fromFiles(context.gitList(ref)))) {
        importers.add(dir);
      }
    }
    const names = new Set<string>();
    const settings =
      kind === 'yarn-berry' ? NewDependencyRule.baseYarnrc(context, ref) : PnpmWorkspace.settings(workspace);
    for (const importer of importers) {
      const path = importer === '.' ? 'package.json' : `${importer}/package.json`;
      const text = context.gitShow(ref, path);
      if (text !== undefined) {
        for (const dep of DirectDependencies.of(ReadManifests.fromText(importer, `${ref}:${path}`, text))) {
          names.add(DependencyIdentity.of(dep.name, dep.specifier, importer, settings));
        }
      }
    }
    for (const config of ConfigDependencies.of(workspace, `${ref}:${PnpmWorkspace.FILE}`)) {
      names.add(config.name);
    }
    if (kind === 'yarn-berry') {
      try {
        const entries = YarnToolchain.entries(
          context.gitShow(ref, YarnToolchain.FILE),
          (path) => context.gitShow(ref, path),
          `${ref}:${YarnToolchain.FILE}`,
        );
        for (const entry of entries) {
          names.add(entry.name);
        }
      } catch (error) {
        // An unread base setting does not widen the base: everything current is judged as new.
        if (!(error instanceof InputUnreadableError)) {
          throw error;
        }
      }
    }
    return names;
  }

  /**
   * `.yarnrc.yml` version catalogs of the base (yarn 4.10+). An unread setting
   * does not widen the base: `catalog:` of the base stays an unresolved identity, and everything
   * current is judged as new.
   */
  private static baseYarnrc(context: RuleContext, ref: string): YamlObject {
    const text = context.gitShow(ref, YarnrcYml.FILE);
    try {
      return YarnrcYml.settings(
        text === undefined ? undefined : YarnrcYml.parse(text, `${ref}:${YarnrcYml.FILE}`),
      );
    } catch (error) {
      if (!(error instanceof InputUnreadableError)) {
        throw error;
      }
      return Object.create(null);
    }
  }
}
