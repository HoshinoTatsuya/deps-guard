import { InputUnreadableError } from '../input-unreadable.error';
import type { Lockfile } from '../types/lockfile.type';
import type { RegistryDeclaration } from '../types/registry-declaration.type';
import { RcFile } from './rc-file';
import { YarnrcYml } from './yarnrc-yml';

/**
 * Install registries set in the project: `registry` and `@scope:registry` in
 * `.npmrc` (npm, pnpm, yarn 1) and in `.yarnrc` (yarn 1). A package without a URL in
 * the lockfile is installed exactly from here, not from `sources.defaultRegistry`.
 * The other lines of these files (tokens) are not parsed. yarn 2+ does not read `.npmrc` and
 * `.yarnrc`: its registries are `npmRegistryServer` and
 * `npmScopes.<scope>.npmRegistryServer` in `.yarnrc.yml`.
 */
export class ReadRegistrySettings {
  public static read(root: string, kind: Lockfile['kind']): RegistryDeclaration[] {
    if (kind === 'yarn-berry') {
      return ReadRegistrySettings.berry(root);
    }
    const wanted = (key: string): boolean => key === 'registry' || /^@[^:\s]+:registry$/.test(key);
    const files: Array<'.npmrc' | '.yarnrc'> = kind === 'yarn' ? ['.npmrc', '.yarnrc'] : ['.npmrc'];
    return files.flatMap((file) =>
      [...RcFile.read(root, file, wanted)].map(([key, { value, line }]) => ({
        key,
        scope: key === 'registry' ? undefined : key.slice(0, key.indexOf(':')),
        value,
        path: file,
        line,
      })),
    );
  }

  private static berry(root: string): RegistryDeclaration[] {
    const document = YarnrcYml.read(root);
    const settings = YarnrcYml.settings(document);
    const found: RegistryDeclaration[] = [];
    const take = (
      owner: Record<string, unknown>,
      key: string,
      label: string,
      scope: string | undefined,
    ): void => {
      if (!Object.hasOwn(owner, key)) {
        return;
      }
      const value = owner[key];
      const line = document?.lineOf(owner as never, key);
      if (typeof value !== 'string' || value.trim() === '') {
        throw new InputUnreadableError(YarnrcYml.FILE, `${label}: expected a registry URL`, line);
      }
      found.push({ key: label, scope, value, path: YarnrcYml.FILE, line: line ?? 1 });
    };
    take(settings, 'npmRegistryServer', 'npmRegistryServer', undefined);
    const scopes = settings.npmScopes;
    if (scopes !== undefined && scopes !== null) {
      if (typeof scopes !== 'object' || Array.isArray(scopes)) {
        throw new InputUnreadableError(
          YarnrcYml.FILE,
          'npmScopes: expected a mapping',
          document?.lineOf(settings, 'npmScopes'),
        );
      }
      for (const [name, body] of Object.entries(scopes)) {
        if (typeof body !== 'object' || body === null || Array.isArray(body)) {
          throw new InputUnreadableError(
            YarnrcYml.FILE,
            `npmScopes.${name}: expected a mapping`,
            document?.lineOf(scopes, name),
          );
        }
        const scope = name.startsWith('@') ? name : `@${name}`;
        take(
          body as Record<string, unknown>,
          'npmRegistryServer',
          `npmScopes.${name}.npmRegistryServer`,
          scope,
        );
      }
    }
    return found;
  }
}
