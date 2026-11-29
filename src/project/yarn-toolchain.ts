import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, posix, sep } from 'node:path';

import { InputUnreadableError } from '../input-unreadable.error';
import { PackageOrigin } from '../lockfile/package-origin';
import type { YamlDocument } from '../types/yaml-document.type';
import type { YamlObject } from '../types/yaml-object.type';
import { YamlSubset } from '../yaml/yaml-subset';
import { YamlSubsetError } from '../yaml/yaml-subset.error';
import { DependencyIdentity } from './dependency-identity';

/**
 * Code and dependencies that `.yarnrc.yml` of yarn 2+ brings into the install, treated as
 * direct dependencies (judged by `new-dependency` relative to the base):
 *
 * - `yarnPath`: a yarn file from the repository, run by ANY yarn command;
 * - `plugins`: plugin files (an entry as a string or `path:`), also run
 *   by any command; yarn 4.0.2 does not verify the entry `checksum` (measured);
 * - `packageExtensions.<selector>.dependencies`: dependencies yarn
 *   adds to someone else's package (in yarn.lock they are visible as tree packages, while the
 *   extended package does not show them).
 *
 * The identity of a file is `yarnPath@<path>#sha256=<hash>` / `plugin@<path>#sha256=<hash>`:
 * a change of the path OR the contents is a new identity. A path outside the repository, a file
 * that was not read, a plugin without `path` (yarn will not load it: it does not download a `spec` by
 * URL, measured), an entry not in the form are "not read".
 */
export class YarnToolchain {
  public static readonly FILE = '.yarnrc.yml';

  /**
   * `.yarnrc.yml` identities from the text `text`; `read` is the contents of a
   * repository file by a path from the root (`undefined` means missing or not read).
   */
  public static entries(
    text: string | undefined,
    read: (path: string) => string | undefined,
    label: string = YarnToolchain.FILE,
  ): Array<{ name: string; line?: number; what: string }> {
    if (text === undefined) {
      return [];
    }
    let document: YamlDocument;
    try {
      document = YamlSubset.parseFailsafe(text);
    } catch (error) {
      if (error instanceof YamlSubsetError) {
        throw new InputUnreadableError(label, error.detail, error.line);
      }
      throw error;
    }
    const settings = YarnToolchain.object(document.value) ?? {};
    const found: Array<{ name: string; line?: number; what: string }> = [];
    const add = (name: string, line: number | undefined, what: string): void => {
      found.push({ name, ...(line === undefined ? {} : { line }), what });
    };
    const fail = (detail: string, line: number | undefined): never => {
      throw new InputUnreadableError(label, detail, line);
    };
    if (Object.hasOwn(settings, 'yarnPath')) {
      const line = document.lineOf(settings, 'yarnPath');
      const path = settings.yarnPath;
      if (typeof path !== 'string' || path === '') {
        fail('yarnPath: expected a file path', line);
      }
      add(
        YarnToolchain.fileSubject('yarnPath', path as string, read, label, line),
        line,
        `yarnPath: ${String(path)} — run by any yarn command`,
      );
    }
    const plugins = settings.plugins;
    if (plugins !== undefined && plugins !== null) {
      if (!Array.isArray(plugins)) {
        fail('plugins: expected a list', document.lineOf(settings, 'plugins'));
      }
      const line = document.lineOf(settings, 'plugins');
      for (const plugin of plugins as unknown[]) {
        const body = YarnToolchain.object(plugin);
        const path = typeof plugin === 'string' ? plugin : body?.path;
        if (typeof path !== 'string' || path === '') {
          fail(
            typeof body?.spec === 'string'
              ? `plugins: plugin "${body.spec}" without path — yarn will not load it (spec is not downloaded); write a path to a file in the repository`
              : 'plugins: expected a path string or { path: … }',
            line,
          );
        }
        add(
          YarnToolchain.fileSubject('plugin', path as string, read, label, line),
          line,
          `plugins: ${String(path)} — run by any yarn command`,
        );
      }
    }
    const extensions = settings.packageExtensions;
    if (extensions !== undefined && extensions !== null) {
      const table =
        YarnToolchain.object(extensions) ??
        fail('packageExtensions: expected a mapping', document.lineOf(settings, 'packageExtensions'));
      for (const [selector, extension] of Object.entries(table)) {
        const line = document.lineOf(table, selector);
        const body =
          YarnToolchain.object(extension) ??
          fail(`packageExtensions["${selector}"]: expected a mapping`, line);
        for (const key of Object.keys(body)) {
          if (!['dependencies', 'peerDependencies', 'peerDependenciesMeta'].includes(key)) {
            fail(`packageExtensions["${selector}"].${key}: field not parsed`, line);
          }
        }
        const deps = body.dependencies;
        if (deps === undefined || deps === null) {
          continue;
        }
        const map =
          YarnToolchain.object(deps) ??
          fail(`packageExtensions["${selector}"].dependencies: expected a mapping`, line);
        for (const [name, specifier] of Object.entries(map)) {
          if (typeof specifier !== 'string') {
            fail(
              `packageExtensions["${selector}"].dependencies.${name}: expected a string`,
              document.lineOf(map, name) ?? line,
            );
          }
          add(
            DependencyIdentity.of(name, specifier as string, '.', Object.create(null)),
            document.lineOf(map, name) ?? line,
            `packageExtensions["${selector}"].dependencies: ${name}@${String(specifier)} — yarn adds it to the package`,
          );
        }
      }
    }
    return found;
  }

  /** `.yarnrc.yml` identities of the working tree (files from disk, only inside the root). */
  public static onDisk(root: string): Array<{ name: string; line?: number; what: string }> {
    const path = join(root, YarnToolchain.FILE);
    return YarnToolchain.entries(
      existsSync(path) ? readFileSync(path, 'utf8') : undefined,
      YarnToolchain.diskReader(root),
    );
  }

  /** A repository file by a path from the root; a link leading outside the root is not read. */
  public static diskReader(root: string): (path: string) => string | undefined {
    return (path) => {
      try {
        const base = realpathSync(root);
        const full = realpathSync(join(root, path));
        return full.startsWith(`${base}${sep}`) ? readFileSync(full, 'utf8') : undefined;
      } catch {
        return undefined;
      }
    };
  }

  private static fileSubject(
    kind: 'yarnPath' | 'plugin',
    raw: string,
    read: (path: string) => string | undefined,
    label: string,
    line: number | undefined,
  ): string {
    const path = posix.normalize(raw.replace(/\\/g, '/'));
    if (PackageOrigin.isAbsolute(raw) || path === '..' || path.startsWith('../')) {
      throw new InputUnreadableError(
        label,
        `${kind}: ${raw} — outside the repository: the gate does not see it`,
        line,
      );
    }
    const text = read(path);
    if (text === undefined) {
      throw new InputUnreadableError(label, `${kind}: file ${path} not read`, line);
    }
    return `${kind}@${path}#sha256=${createHash('sha256').update(text).digest('hex')}`;
  }

  private static object(value: unknown): YamlObject | undefined {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as YamlObject)
      : undefined;
  }
}
