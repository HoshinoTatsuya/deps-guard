import { InputUnreadableError } from '../input-unreadable.error';
import type { LockedPackage } from '../types/locked-package.type';
import type { Lockfile } from '../types/lockfile.type';
import { PackageOrigin } from './package-origin';

/**
 * yarn.lock version 1 (yarn classic). The yarn 2+ format (`__metadata`) is refused.
 * yarn stores neither the direct dependencies of a project nor the install script flag:
 * the comparison with package.json goes by `name@specifier` selectors, scripts come from
 * the registry metadata.
 *
 * The package name is the real one, not the alias key (`"lodash@npm:lodahs@1.0.0"` is
 * the package `lodahs`); an entry without `resolved` (that is how yarn writes `file:` and `link:`)
 * is judged by the specifier and not counted as a registry one.
 */
export class ParseYarnLock {
  public static parse(text: string, path: string): Lockfile {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    if (/^__metadata:/m.test(text)) {
      throw new InputUnreadableError(
        path,
        'yarn.lock of the yarn 2+ format is not supported (yarn v1 is supported)',
      );
    }
    if (!lines.some((line) => /^# yarn lockfile v1\s*$/.test(line))) {
      throw new InputUnreadableError(path, 'no "# yarn lockfile v1" header');
    }
    const packages: LockedPackage[] = [];
    const selectors = new Set<string>();
    const keyOf = new Map<string, string>();
    const requires = new Map<string, string[]>();
    let current:
      | {
          selectors: string[];
          line: number;
          fields: Map<string, string>;
          block: string | undefined;
          requires: string[];
        }
      | undefined;
    const flush = (): void => {
      if (!current) {
        return;
      }
      const first = current.selectors[0] as string;
      const target = PackageOrigin.ofSelector(first);
      const version = current.fields.get('version');
      if (target === undefined || version === undefined) {
        throw new InputUnreadableError(path, `entry "${first}": no name or version`, current.line);
      }
      for (const selector of current.selectors.slice(1)) {
        if (PackageOrigin.ofSelector(selector)?.name !== target.name) {
          throw new InputUnreadableError(
            path,
            `entry "${first}": selector "${selector}" of another package in the same entry`,
            current.line,
          );
        }
      }
      const integrity = current.fields.get('integrity');
      const resolved = current.fields.get('resolved');
      const key = current.selectors.join(', ');
      for (const selector of current.selectors) {
        keyOf.set(selector, key);
      }
      requires.set(key, current.requires);
      packages.push({
        name: target.name,
        version,
        key,
        line: current.line,
        source:
          resolved === undefined
            ? PackageOrigin.fromSpecifier(target.specifier)
            : PackageOrigin.fromUrl(resolved),
        ...(integrity === undefined ? {} : { integrity }),
      });
      current = undefined;
    };
    lines.forEach((line, index) => {
      const no = index + 1;
      if (line.trim() === '' || line.startsWith('#')) {
        return;
      }
      if (!line.startsWith(' ')) {
        flush();
        if (!line.endsWith(':')) {
          throw new InputUnreadableError(path, 'expected a selector line ending with ":"', no);
        }
        const list = line
          .slice(0, -1)
          .split(/,\s*/)
          .map((selector) => ParseYarnLock.unquote(selector.trim(), path, no));
        for (const selector of list) {
          selectors.add(selector);
        }
        current = { selectors: list, line: no, fields: new Map(), block: undefined, requires: [] };
        return;
      }
      if (!current) {
        throw new InputUnreadableError(path, 'field outside an entry', no);
      }
      const field = /^ {2}([A-Za-z]+)(?: (.+)|:)$/.exec(line);
      if (field?.[1] !== undefined) {
        current.block = field[2] === undefined ? field[1] : undefined;
        if (field[2] !== undefined) {
          if (current.fields.has(field[1])) {
            throw new InputUnreadableError(path, `field "${field[1]}" repeated`, no);
          }
          current.fields.set(field[1], ParseYarnLock.unquote(field[2], path, no));
        }
        return;
      }
      if (!/^ {4,}\S/.test(line)) {
        throw new InputUnreadableError(path, `line not parsed: ${line.trim()}`, no);
      }
      if (current.block === 'dependencies' || current.block === 'optionalDependencies') {
        const dep = /^ {4}("(?:[^"\\]|\\.)*"|[^\s"]+) ("(?:[^"\\]|\\.)*"|[^\s"]+)$/.exec(line);
        if (dep?.[1] === undefined || dep[2] === undefined) {
          throw new InputUnreadableError(path, `${current.block}: line not parsed: ${line.trim()}`, no);
        }
        current.requires.push(
          `${ParseYarnLock.unquote(dep[1], path, no)}@${ParseYarnLock.unquote(dep[2], path, no)}`,
        );
      }
    });
    flush();
    // Edges: an entry dependency `name "range"` is the entry with the selector `name@range`
    // (for an alias, `db@npm:target@range`, the target entry). yarn 1 does not install peer dependencies.
    const linked = packages.map((pkg): LockedPackage => {
      const deps = [
        ...new Set(
          (requires.get(pkg.key) ?? [])
            .map((selector) => keyOf.get(selector))
            .filter((key): key is string => key !== undefined && key !== pkg.key),
        ),
      ];
      return deps.length === 0 ? pkg : { ...pkg, dependencies: deps };
    });
    return { kind: 'yarn', path, packages: linked, selectors };
  }

  private static unquote(value: string, path: string, no: number): string {
    if (!value.startsWith('"')) {
      return value;
    }
    try {
      return JSON.parse(value) as string;
    } catch {
      throw new InputUnreadableError(path, `quoted string not parsed: ${value}`, no);
    }
  }
}
