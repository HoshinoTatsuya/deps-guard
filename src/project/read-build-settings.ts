import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { InputUnreadableError } from '../input-unreadable.error';
import type { BuildSettings } from '../types/build-settings.type';
import type { Lockfile } from '../types/lockfile.type';
import type { Manifest } from '../types/manifest.type';
import { RcFile } from './rc-file';
import { YarnrcYml } from './yarnrc-yml';

/**
 * Decisions on install scripts come exactly from the sources the manager of this
 * version reads (measured on pnpm 9.15, 11.1, 12.4 and yarn 1.22):
 *
 * - npm: `ignore-scripts=true` in `.npmrc`;
 * - yarn 1: `ignore-scripts true` in `.yarnrc` (yarn 1 does NOT read `.npmrc` for this
 *   and runs postinstall);
 * - pnpm < 10: the `pnpm` field of package.json (`onlyBuiltDependencies`,
 *   `onlyBuiltDependenciesFile`, `neverBuiltDependencies`) and `ignore-scripts`
 *   in `.npmrc`; these versions do not read pnpm-workspace.yaml for settings;
 * - pnpm 11+: only pnpm-workspace.yaml: `allowBuilds`,
 *   `dangerouslyAllowAllBuilds`, `ignoreScripts`. The `pnpm` field of package.json,
 *   `.npmrc` and the keys `onlyBuiltDependencies`/`neverBuiltDependencies`/
 *   `ignoredBuiltDependencies` are not read by them;
 * - pnpm 12.11+: also `permissions.<key>.build` (true/false): an entry for the same
 *   key as in `allowBuilds` overrides it; different keys of one package
 *   (`name` and `name@version`): the ban is stronger (measured on pnpm 12.11.0 and 12.21.0);
 *   a string instead of a boolean is no decision; pnpm 12.10 and older do not read
 *   `permissions` (the "not recognized" warning);
 * - pnpm 10 and an unpinned version: all sources at once;
 * - yarn 2+: `enableScripts` in `.yarnrc.yml` (false means scripts of the others
 *   are forbidden) and `dependenciesMeta.<package[@version]>.built` of the root
 *   package.json (true means allowed even with `enableScripts: false`, false means
 *   forbidden); measured on yarn 4.0.2–4.18.1. Without `enableScripts` the yarn.lock
 *   format decides: 9+ is written by yarn 4.14+, where scripts are forbidden by default
 *   (and an older yarn in CI will not accept such a file: `--immutable` refuses); 8 and
 *   older mean scripts are allowed (yarn 4.14+ on such a file appends
 *   `enableScripts: true` itself). With `enableImmutableInstalls: false` the format
 *   does not prove the yarn generation. yarn 2+ does not read `.npmrc` and `.yarnrc`.
 *
 * A key that is set but not read by this version does not count as a decision and
 * is named in the finding. From `.npmrc` and `.yarnrc` only the named keys are read:
 * the same files hold registry tokens.
 */
export class ReadBuildSettings {
  private static readonly ALL_KEYS = [
    'allowBuilds',
    'onlyBuiltDependencies',
    'onlyBuiltDependenciesFile',
    'ignoredBuiltDependencies',
    'neverBuiltDependencies',
    'dangerouslyAllowAllBuilds',
    'ignoreScripts',
    'permissions',
  ] as const;

  private static readonly PNPM9_KEYS = [
    'onlyBuiltDependencies',
    'onlyBuiltDependenciesFile',
    'neverBuiltDependencies',
  ] as const;

  private static readonly PNPM11_KEYS = [
    'allowBuilds',
    'dangerouslyAllowAllBuilds',
    'ignoreScripts',
  ] as const;

  /** pnpm 12.11+: `permissions` (the `build` decision overrides `allowBuilds`). */
  private static readonly PNPM12_11_KEYS = [...ReadBuildSettings.PNPM11_KEYS, 'permissions'] as const;

  public static read(
    root: string,
    rootManifest: Manifest,
    kind: Lockfile['kind'],
    pnpmSettings: Readonly<Record<string, unknown>> = {},
    berryFormat?: number,
  ): BuildSettings {
    const allow = new Set<string>();
    const deny = new Set<string>();
    const sources: string[] = [];
    const unread: string[] = [];
    let hasOnlyBuiltDependencies = false;
    let allowAll = false;
    let ignoreScripts = false;
    const npmrc = RcFile.read(
      root,
      '.npmrc',
      (key) => key === 'ignore-scripts' || key === 'dangerously-allow-all-builds',
    );
    const npmrcFlag = (key: string): boolean => npmrc.get(key)?.value === 'true';
    if (kind === 'npm') {
      ignoreScripts = npmrcFlag('ignore-scripts');
      return {
        manager: kind,
        allow,
        deny,
        hasOnlyBuiltDependencies,
        allowAll,
        ignoreScripts,
        sources,
        unread,
      };
    }
    if (kind === 'yarn-berry') {
      return ReadBuildSettings.berry(root, rootManifest, npmrc.has('ignore-scripts'), berryFormat);
    }
    if (kind === 'yarn') {
      const yarnrc = RcFile.read(root, '.yarnrc', (key) => key === 'ignore-scripts');
      ignoreScripts = yarnrc.get('ignore-scripts')?.value === 'true';
      if (npmrc.has('ignore-scripts')) {
        unread.push(
          '.npmrc: ignore-scripts (yarn 1 does not read it; ignore-scripts true in .yarnrc is required)',
        );
      }
      return {
        manager: kind,
        allow,
        deny,
        hasOnlyBuiltDependencies,
        allowAll,
        ignoreScripts,
        sources,
        unread,
      };
    }
    const version = ReadBuildSettings.pnpmVersion(rootManifest.json);
    const major = version?.major;
    const label = version === undefined ? '?' : `${version.major}.${version.minor}`;
    // allowBuilds and permissions.<key>.build are one table: a permissions entry overrides the same key.
    const decisions = new Map<string, boolean>();
    const fromPermissions = new Set<string>();
    const apply = (
      settings: Readonly<Record<string, unknown>>,
      path: string,
      keys: readonly string[],
    ): void => {
      const fail = (detail: string): never => {
        throw new InputUnreadableError(path, detail);
      };
      let used = false;
      for (const key of ReadBuildSettings.ALL_KEYS) {
        if (!Object.hasOwn(settings, key) || settings[key] === undefined || settings[key] === null) {
          continue;
        }
        if (!keys.includes(key)) {
          unread.push(
            key === 'permissions'
              ? `${path}: permissions (pnpm ${label} does not read it; 12.11+ is required)`
              : `${path}: ${key} (pnpm ${major ?? '?'} does not read it)`,
          );
          continue;
        }
        used = true;
        const value = settings[key];
        if (key === 'allowBuilds') {
          if (typeof value !== 'object' || Array.isArray(value)) {
            fail('allowBuilds: expected a mapping "package: true|false"');
          }
          for (const [name, decision] of Object.entries(value as Record<string, unknown>)) {
            if (typeof decision === 'string') {
              // The pnpm 11+ placeholder "set this to true or false" (and any string) is no decision:
              // the package is judged as a package without a decision, not as an unread setting.
              unread.push(
                `${path}: allowBuilds.${name} = "${decision}" — no decision (true or false is required)`,
              );
              continue;
            }
            if (decision !== true && decision !== false) {
              fail(`allowBuilds.${name}: expected true or false`);
            }
            if (!fromPermissions.has(name)) {
              decisions.set(name, decision as boolean);
            }
          }
        } else if (key === 'permissions') {
          if (typeof value !== 'object' || Array.isArray(value)) {
            fail('permissions: expected a mapping "package: { build: true|false }"');
          }
          for (const [name, entry] of Object.entries(value as Record<string, unknown>)) {
            if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
              fail(`permissions.${name}: expected a mapping of capabilities (build, skills)`);
            }
            const build = (entry as Record<string, unknown>).build;
            if (build === undefined || build === null) {
              continue;
            }
            if (typeof build === 'string') {
              unread.push(
                `${path}: permissions.${name}.build = "${build}" — no decision (true or false is required)`,
              );
              continue;
            }
            if (build !== true && build !== false) {
              fail(`permissions.${name}.build: expected true or false`);
            }
            decisions.set(name, build as boolean);
            fromPermissions.add(name);
          }
        } else if (key === 'dangerouslyAllowAllBuilds' || key === 'ignoreScripts') {
          if (typeof value !== 'boolean') {
            fail(`${key}: expected true or false`);
          }
          allowAll ||= key === 'dangerouslyAllowAllBuilds' && value === true;
          ignoreScripts ||= key === 'ignoreScripts' && value === true;
        } else {
          const list =
            key === 'onlyBuiltDependenciesFile' ? ReadBuildSettings.listFile(root, value, path) : value;
          if (!Array.isArray(list) || list.some((item) => typeof item !== 'string')) {
            fail(`${key}: expected a list of names`);
          }
          hasOnlyBuiltDependencies ||= key === 'onlyBuiltDependencies' || key === 'onlyBuiltDependenciesFile';
          for (const name of list as string[]) {
            (key === 'onlyBuiltDependencies' || key === 'onlyBuiltDependenciesFile' ? allow : deny).add(name);
          }
        }
      }
      if (used) {
        sources.push(path);
      }
    };
    const modern = major !== undefined && major >= 11;
    const legacy = major !== undefined && major < 10;
    const permissions =
      version !== undefined && (version.major > 12 || (version.major === 12 && version.minor >= 11));
    const workspaceKeys = permissions
      ? ReadBuildSettings.PNPM12_11_KEYS
      : modern
        ? ReadBuildSettings.PNPM11_KEYS
        : legacy
          ? []
          : ReadBuildSettings.ALL_KEYS;
    const fieldKeys = modern ? [] : legacy ? ReadBuildSettings.PNPM9_KEYS : ReadBuildSettings.ALL_KEYS;
    apply(pnpmSettings, 'pnpm-workspace.yaml', workspaceKeys);
    const pnpmField = rootManifest.json.pnpm;
    if (typeof pnpmField === 'object' && pnpmField !== null && !Array.isArray(pnpmField)) {
      apply(pnpmField as Record<string, unknown>, `${rootManifest.path} (pnpm)`, fieldKeys);
    }
    for (const key of ['ignore-scripts', 'dangerously-allow-all-builds']) {
      const readable = !modern && (key === 'ignore-scripts' || !legacy);
      if (!npmrc.has(key)) {
        continue;
      }
      if (!readable) {
        unread.push(`.npmrc: ${key} (pnpm ${major} does not read it)`);
        continue;
      }
      ignoreScripts ||= key === 'ignore-scripts' && npmrcFlag(key);
      allowAll ||= key === 'dangerously-allow-all-builds' && npmrcFlag(key);
    }
    for (const [name, decision] of decisions) {
      (decision ? allow : deny).add(name);
    }
    return {
      manager: kind,
      ...(version === undefined ? {} : { pnpmMajor: version.major, pnpmVersion: label }),
      allow,
      deny,
      hasOnlyBuiltDependencies,
      allowAll,
      ignoreScripts,
      sources,
      unread,
    };
  }

  private static berry(
    root: string,
    rootManifest: Manifest,
    npmrcIgnore: boolean,
    format: number | undefined,
  ): BuildSettings {
    const allow = new Set<string>();
    const deny = new Set<string>();
    const unread: string[] = [];
    const sources: string[] = [];
    const yarnrc = YarnrcYml.read(root);
    const enable = YarnrcYml.flag(yarnrc, 'enableScripts');
    // Format 9+ is written by yarn 4.14+; an older yarn in CI will not accept it while the install is immutable.
    let modern = format !== undefined && format >= 9;
    if (modern) {
      const immutable = YarnrcYml.flag(yarnrc, 'enableImmutableInstalls');
      if (immutable === false || immutable === 'env') {
        modern = false;
        if (enable === undefined) {
          unread.push(
            `${YarnrcYml.FILE}: enableImmutableInstalls ${immutable === 'env' ? 'from an environment variable' : 'false'} — yarn older than 4.14 will install yarn.lock of format ${format}, rewriting it, and run the scripts of everyone: the yarn 4.14+ default is not confirmed`,
          );
        }
      }
    }
    let blocked = false;
    let blockedByDefault = false;
    if (enable === 'env') {
      unread.push(`${YarnrcYml.FILE}: enableScripts from an environment variable — the gate does not see it`);
    } else if (enable !== undefined) {
      sources.push(YarnrcYml.FILE);
      blocked = !enable;
    } else if (modern) {
      blocked = true;
      blockedByDefault = true;
    }
    const meta = rootManifest.json.dependenciesMeta;
    if (meta !== undefined && meta !== null) {
      if (typeof meta !== 'object' || Array.isArray(meta)) {
        throw new InputUnreadableError(rootManifest.path, 'dependenciesMeta: expected a mapping');
      }
      for (const [name, entry] of Object.entries(meta as Record<string, unknown>)) {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
          throw new InputUnreadableError(rootManifest.path, `dependenciesMeta.${name}: expected a mapping`);
        }
        if (!Object.hasOwn(entry, 'built')) {
          continue;
        }
        const built = (entry as Record<string, unknown>).built;
        if (typeof built !== 'boolean') {
          throw new InputUnreadableError(
            rootManifest.path,
            `dependenciesMeta.${name}.built: expected true or false`,
          );
        }
        (built ? allow : deny).add(name);
        if (!sources.includes(rootManifest.path)) {
          sources.push(rootManifest.path);
        }
      }
    }
    if (npmrcIgnore) {
      unread.push(
        '.npmrc: ignore-scripts (yarn 2+ does not read .npmrc; enableScripts: false in .yarnrc.yml is required)',
      );
    }
    if (RcFile.read(root, '.yarnrc', (key) => key === 'ignore-scripts').has('ignore-scripts')) {
      unread.push(
        '.yarnrc: ignore-scripts (yarn 2+ does not read .yarnrc; enableScripts: false in .yarnrc.yml is required)',
      );
    }
    return {
      manager: 'yarn-berry',
      allow,
      deny,
      // Like onlyBuiltDependencies: the others are forbidden, and the listed ones run.
      hasOnlyBuiltDependencies: blocked,
      allowAll: false,
      ignoreScripts: false,
      execGated: modern,
      ...(blockedByDefault ? { blockedByDefault } : {}),
      sources,
      unread,
    };
  }

  /**
   * The pnpm version (major and minor): `packageManager: pnpm@X.Y.Z`, otherwise
   * `devEngines.packageManager` with the version `X.Y.Z`/`^X.Y.Z` (for `^` the lower
   * bound: a decision is read only if EVERY allowed version reads it).
   */
  private static pnpmVersion(
    json: Readonly<Record<string, unknown>>,
  ): { major: number; minor: number } | undefined {
    const manager = json.packageManager;
    if (typeof manager === 'string') {
      const match = /^pnpm@(\d+)\.(\d+)\.\d+/.exec(manager);
      return match === null ? undefined : { major: Number(match[1]), minor: Number(match[2]) };
    }
    const engines = (json.devEngines as { packageManager?: unknown } | undefined)?.packageManager;
    const list = Array.isArray(engines) ? engines : engines === undefined ? [] : [engines];
    for (const entry of list) {
      const { name, version } = (entry ?? {}) as { name?: unknown; version?: unknown };
      const match = typeof version === 'string' ? /^\^?(\d+)\.(\d+)\.\d+$/.exec(version) : null;
      if (name === 'pnpm' && match !== null && Number(match[1]) > 0) {
        return { major: Number(match[1]), minor: Number(match[2]) };
      }
    }
    return undefined;
  }

  private static listFile(root: string, value: unknown, path: string): unknown {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new InputUnreadableError(path, 'onlyBuiltDependenciesFile: expected a path to a JSON list');
    }
    try {
      return JSON.parse(readFileSync(join(root, value), 'utf8').replace(/^\uFEFF/, '')) as unknown;
    } catch (error) {
      throw new InputUnreadableError(
        value,
        `onlyBuiltDependenciesFile not read (${(error as Error).message})`,
      );
    }
  }
}
