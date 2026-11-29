/**
 * The name and version from a lockfile entry key: `name@version`, `@scope/name@version`,
 * in pnpm lockfile v6 with a leading `/` and a peer dependency suffix `(…)`.
 * The version can be a URL (`name@https://…`, `name@file:…`): the separator is the
 * first `@` after the name, and the name contains no `@` inside.
 */
export class PackageKey {
  public static split(key: string): { name: string; version: string } | undefined {
    const bare = key.startsWith('/') ? key.slice(1) : key;
    const nameEnd = bare.startsWith('@') ? bare.indexOf('@', bare.indexOf('/') + 1) : bare.indexOf('@');
    if (nameEnd <= 0 || (bare.startsWith('@') && bare.indexOf('/') < 0)) {
      return undefined;
    }
    const name = bare.slice(0, nameEnd);
    const rawVersion = bare.slice(nameEnd + 1);
    const peers = /^[^(]*?(?=\()/.exec(rawVersion);
    const version = peers ? peers[0] : rawVersion;
    return version === '' ? undefined : { name, version };
  }
}
