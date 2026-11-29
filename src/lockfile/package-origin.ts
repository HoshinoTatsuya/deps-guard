import { posix, win32 } from 'node:path';

import type { PackageSource } from '../types/package-source.type';
import type { PackageTarget } from '../types/package-target.type';

/**
 * The only place where a lockfile entry or a package.json specifier
 * yields WHAT package is installed and FROM WHERE: the real name (for an `npm:` alias
 * the target name, not the key), the range and the source. The npm, pnpm and yarn parsers and
 * the rules take this from here: an alias parsed in one place and not parsed
 * in another is a package the rule judges under a foreign name.
 */
export class PackageOrigin {
  /**
   * The target of a dependency `key: specifier` (the protocol is case-insensitive, as
   * in npm: `NPM:` is an alias too): for `npm:name@range`, the name and
   * range of the target; for `jsr:`, the JSR package name in the npm registry (`@jsr/scope__name`);
   * otherwise the key and the specifier as is.
   */
  public static target(key: string, specifier: string): PackageTarget {
    const spec = specifier.trim();
    const range = PackageOrigin.rangeOf(spec);
    if (/^npm:/i.test(spec) && PackageOrigin.isBareRange(spec.slice('npm:'.length))) {
      return { name: key, range: range ?? '', aliased: false };
    }
    if (/^npm:/i.test(spec) && range !== undefined) {
      const name = (PackageOrigin.splitNameRange(spec.slice('npm:'.length)) as { name: string }).name;
      return { name, range, aliased: name !== key };
    }
    if (/^jsr:/i.test(spec) && range !== undefined) {
      const rest = spec.slice('jsr:'.length);
      const jsrName = rest.startsWith('@')
        ? (PackageOrigin.splitNameRange(rest) as { name: string }).name
        : key;
      const scoped = /^@([^/]+)\/(.+)$/.exec(jsrName);
      if (scoped?.[1] !== undefined && scoped[2] !== undefined) {
        return { name: `@jsr/${scoped[1]}__${scoped[2]}`, range, aliased: true };
      }
    }
    return { name: key, range: spec, aliased: false };
  }

  /**
   * The target range of `npm:name[@range]` and `jsr:[@scope/name@]range`
   * (empty means the latest tag); `undefined` means the specifier is not an alias or not parsed.
   */
  public static rangeOf(specifier: string): string | undefined {
    const spec = specifier.trim();
    if (/^npm:/i.test(spec)) {
      const rest = spec.slice('npm:'.length);
      return PackageOrigin.isBareRange(rest) ? rest : PackageOrigin.splitNameRange(rest)?.range;
    }
    if (/^jsr:/i.test(spec)) {
      const rest = spec.slice('jsr:'.length);
      return rest.startsWith('@') ? PackageOrigin.splitNameRange(rest)?.range : rest;
    }
    return undefined;
  }

  /** A yarn selector `key@specifier` → the key and the target; `undefined` means not a selector. */
  public static ofSelector(
    selector: string,
  ): (PackageTarget & { key: string; specifier: string }) | undefined {
    const at = selector.startsWith('@')
      ? selector.indexOf('@', selector.indexOf('/') + 1)
      : selector.indexOf('@');
    if (at <= 0 || (selector.startsWith('@') && selector.indexOf('/') < 0)) {
      return undefined;
    }
    const key = selector.slice(0, at);
    const specifier = selector.slice(at + 1);
    return { key, specifier, ...PackageOrigin.target(key, specifier) };
  }

  /**
   * The source by the `resolved` URL (npm, yarn): no URL means the default
   * registry; `git+…`, `git://`, `ssh://`, `git@host:`, `github:` and so on are
   * git (the commit after `#`); `file:` is a local archive or directory; http(s) is
   * an archive by URL. The scheme is case-insensitive. Anything else is `unknown`.
   */
  public static fromUrl(resolved: string | undefined): PackageSource {
    if (resolved === undefined || resolved === '') {
      return { kind: 'registry-default' };
    }
    if (
      /^(?:git\+|git:\/\/|ssh:\/\/|github:|gitlab:|bitbucket:|gist:|[\w.-]+@[\w.-]+:(?!\/\/))/i.test(
        resolved,
      ) ||
      // yarn 1 also treats http(s) with `.git` at the end of the path (before `#`) as a git URL.
      /^https?:\/\/[^#]+\.git(?:#.*)?$/i.test(resolved)
    ) {
      const hash = resolved.indexOf('#');
      return hash >= 0
        ? { kind: 'git', url: resolved.slice(0, hash), commit: resolved.slice(hash + 1) }
        : { kind: 'git', url: resolved };
    }
    if (/^file:/i.test(resolved)) {
      return PackageOrigin.isArchive(resolved)
        ? { kind: 'file', url: resolved }
        : { kind: 'directory', url: resolved };
    }
    if (/^https?:\/\//i.test(resolved)) {
      const hash = resolved.indexOf('#');
      return { kind: 'tarball', url: hash >= 0 ? resolved.slice(0, hash) : resolved };
    }
    return { kind: 'unknown', url: resolved };
  }

  /**
   * The source by a package.json specifier (or a yarn.lock without a URL), the way
   * npm classifies it (npm-package-arg): the protocol is case-insensitive;
   * `link:` is a link from the `importer` directory; `npm:`/`jsr:` is a registry; `file:` and
   * a path (`./x`, `../x`, `/x`, `~/x`, `C:\x`, any specifier with a slash
   * except `owner/repository`, and a `.tgz` archive) is an archive or a directory;
   * `git+…`, `git://`, `ssh://`, `github:` and so on, `user@host:path` and
   * `owner/repository[#ref]` are git; http(s) is an archive by URL; any other scheme and
   * `workspace:`/`catalog:`/`portal:`/`patch:`/`exec:` are `unknown`; the rest is
   * a registry range, tag or version.
   */
  public static fromSpecifier(specifier: string, importer = '.'): PackageSource {
    const spec = specifier.trim();
    if (/^link:/i.test(spec)) {
      return { kind: 'link', url: PackageOrigin.linkTarget(importer, spec.slice('link:'.length)) };
    }
    if (/^(?:npm|jsr):/i.test(spec)) {
      return { kind: 'registry-default' };
    }
    if (/^(?:portal|patch|exec|workspace|catalog):/i.test(spec)) {
      return { kind: 'unknown', url: spec };
    }
    if (
      /^(?:file:|git\+|git:\/\/|ssh:\/\/|github:|gitlab:|bitbucket:|gist:|https?:\/\/)/i.test(spec) ||
      /^[^\s@/:]+@[^\s/:]+:/.test(spec)
    ) {
      return PackageOrigin.fromUrl(spec);
    }
    if (/^(?:\.|~\/|\/|\\|[a-zA-Z]:)/.test(spec)) {
      return { kind: PackageOrigin.isArchive(spec) ? 'file' : 'directory', url: `file:${spec}` };
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(spec)) {
      return { kind: 'unknown', url: spec };
    }
    const shorthand = /^([^@\s\\/#]+\/[^\s\\/#]+)(?:#(.*))?$/.exec(spec);
    if (shorthand !== null && !PackageOrigin.isArchive(shorthand[1] as string)) {
      return {
        kind: 'git',
        url: `github:${shorthand[1]}`,
        ...(shorthand[2] === undefined ? {} : { commit: shorthand[2] }),
      };
    }
    if (/[\\/]/.test(spec) || PackageOrigin.isArchive(spec)) {
      return { kind: PackageOrigin.isArchive(spec) ? 'file' : 'directory', url: `file:${spec}` };
    }
    return { kind: 'registry-default' };
  }

  /**
   * The target of a `link:` link from the project root. An absolute path (POSIX, `C:\…`,
   * `\\server\…`) stays absolute: `posix.join('.', '/etc/x')` would give
   * `etc/x`, a path inside the repository.
   */
  public static linkTarget(importer: string, path: string): string {
    return PackageOrigin.isAbsolute(path) ? path : posix.normalize(posix.join(importer, path));
  }

  public static isAbsolute(path: string): boolean {
    return posix.isAbsolute(path) || win32.isAbsolute(path) || /^[A-Za-z]:/.test(path);
  }

  private static isArchive(url: string): boolean {
    return /\.(?:tgz|tar\.gz|tar)$/i.test(url);
  }

  /**
   * `npm:` with a range without a name (`npm:^1.0.0`, `npm:1.2.3`, as yarn
   * 2+ writes it): the same package under its own key, not a package named `^1.0.0`.
   */
  private static isBareRange(text: string): boolean {
    return !text.includes('@') && /^(?:[\^~<>=*]|v?\d|[xX](?:$|\.))/.test(text);
  }

  /** `name@range` or `@scope/name@range`; without `@range` an empty range (the latest tag). */
  private static splitNameRange(text: string): { name: string; range: string } | undefined {
    const at = text.startsWith('@') ? text.indexOf('@', text.indexOf('/') + 1) : text.indexOf('@');
    const name = at > 0 ? text.slice(0, at) : text;
    if (name === '' || (name.startsWith('@') && !/^@[^/]+\/[^/]+$/.test(name)) || /[\s:]/.test(name)) {
      return undefined;
    }
    return { name, range: at > 0 ? text.slice(at + 1) : '' };
  }
}
