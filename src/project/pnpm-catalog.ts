import type { YamlObject } from '../types/yaml-object.type';

/**
 * The `catalog:[name]` specifier → the catalog entry (`catalog` is the default
 * catalog, `catalogs.<name>`): pnpm uses pnpm-workspace.yaml, yarn 4.10+
 * uses `.yarnrc.yml` (the same keys). The protocol is case-insensitive, like
 * the other protocols.
 */
export class PnpmCatalog {
  /** `range: undefined` means no entry; `undefined` means the specifier is not `catalog:`. */
  public static lookup(
    settings: YamlObject,
    name: string,
    specifier: string,
    file = 'pnpm-workspace.yaml',
  ): { range: string | undefined; label: string } | undefined {
    const match = /^catalog:(.*)$/i.exec(specifier.trim());
    if (!match) {
      return undefined;
    }
    const catalogName = (match[1] as string).trim() || 'default';
    const own = (value: unknown, key: string): unknown =>
      typeof value === 'object' && value !== null && !Array.isArray(value) && Object.hasOwn(value, key)
        ? (value as Record<string, unknown>)[key]
        : undefined;
    const fromDefault = catalogName === 'default' ? own(settings.catalog, name) : undefined;
    const value = fromDefault ?? own(own(settings.catalogs, catalogName), name);
    const label = catalogName === 'default' ? 'catalog' : `catalogs.${catalogName}`;
    return typeof value === 'string'
      ? { range: value, label: `${label}: "${value}"` }
      : { range: undefined, label: `no ${label}.${name} in ${file}` };
  }
}
