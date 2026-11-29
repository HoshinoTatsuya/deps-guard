import { posix } from 'node:path';

import { PackageOrigin } from '../lockfile/package-origin';
import { ReadRegistrySettings } from '../project/read-registry-settings';
import { YarnrcYml } from '../project/yarnrc-yml';
import type { Finding } from '../types/finding.type';
import type { LockedPackage } from '../types/locked-package.type';
import type { RegistryDeclaration } from '../types/registry-declaration.type';
import type { RuleContext } from '../types/rule-context.type';
import type { RuleOutcome } from '../types/rule-outcome.type';
import { valueText } from '../value-text';
import { AllowEntries } from './allow-entries';

/**
 * Rule 3. Every package comes from an allowed registry (`sources.registries`,
 * compared by scheme, host, port and path prefix) and with integrity that
 * has at least one valid sha256/384/512 token (base64 of exactly the hash
 * length: npm does not verify `sha512-` without a hash at all). git, file, directory,
 * http outside a registry and links outside the repository are a violation without an entry
 * in `sources.allow`; the entry is `name@source` ({@link SourceRule.subjectOf}): an allowance
 * by the name alone would let any other URL through under the same name. git, in addition,
 * only pinned by a commit. A source allowance does not cancel integrity.
 * A package from `bundleDependencies` arrives in the parent's archive and is judged together
 * with it.
 *
 * A package without a URL in the lockfile (that is how pnpm v9 writes the default registry)
 * is installed from the install registry: `registry`/`@scope:registry` in the project
 * `.npmrc` (for yarn also `.yarnrc`), and if it is not set there, from the CI environment,
 * which the gate knows only from `sources.defaultRegistry`. A `.npmrc` registry outside
 * `sources.registries` is a violation; a value from an environment variable and
 * the absence of both are "not verified".
 */
export class SourceRule {
  public static readonly id = 'source' as const;

  public static run(context: RuleContext): RuleOutcome {
    const section = context.config.sources;
    const registries = (section?.registries ?? []).map((url) => new URL(url));
    const findings: Finding[] = [];
    const implicit: string[] = [];
    const nonRegistry = new Set<string>();
    const violation = (pkg: LockedPackage, reason: string): void => {
      findings.push({
        rule: 'source',
        verdict: 'violation',
        path: context.lock.path,
        ...(pkg.line === undefined ? {} : { line: pkg.line }),
        subject: `${pkg.name}@${pkg.version}`,
        reason,
      });
    };
    const defaultRegistry = section?.defaultRegistry;
    if (defaultRegistry !== undefined && !SourceRule.inRegistries(defaultRegistry, registries)) {
      findings.push({
        rule: 'source',
        verdict: 'violation',
        path: context.configPath,
        subject: 'sources.defaultRegistry',
        reason: `the default registry ${defaultRegistry} is not in sources.registries`,
      });
    }
    const declared = ReadRegistrySettings.read(context.root, context.lock.kind);
    if (context.lock.kind === 'yarn-berry') {
      findings.push(...SourceRule.checksumBehavior(context.root));
    }
    findings.push(...SourceRule.declarationFindings(declared, registries));
    for (const pkg of context.lock.packages) {
      const { kind, url } = pkg.source;
      const subject = SourceRule.subjectOf(pkg);
      const allowed = AllowEntries.isAllowed(section?.allow, subject);
      if (kind === 'registry-default') {
        const scope = pkg.name.startsWith('@') ? pkg.name.slice(0, pkg.name.indexOf('/')) : undefined;
        const installedFrom =
          declared.find((entry) => entry.scope !== undefined && entry.scope === scope) ??
          declared.find((entry) => entry.scope === undefined);
        if (installedFrom === undefined && defaultRegistry === undefined) {
          implicit.push(`${pkg.name}@${pkg.version}`);
        }
      } else if (kind === 'tarball') {
        if (!SourceRule.inRegistries(url ?? '', registries)) {
          nonRegistry.add(subject);
          if (!allowed) {
            violation(
              pkg,
              `archive not from an allowed registry: ${SourceRule.display(url ?? '')}; the allowance is sources.allow["${subject}"]`,
            );
          }
        }
      } else if (kind === 'link') {
        const target = posix.normalize(url ?? '');
        if (target === '..' || target.startsWith('../') || PackageOrigin.isAbsolute(url ?? '')) {
          nonRegistry.add(subject);
          if (!allowed) {
            violation(
              pkg,
              `link outside the repository: ${url}; the allowance is sources.allow["${subject}"]`,
            );
          }
        }
      } else if (kind !== 'bundled') {
        nonRegistry.add(subject);
        if (!allowed) {
          violation(
            pkg,
            `source ${kind}${url ? ` (${SourceRule.display(url)})` : ''} — not a registry; a sources.allow["${subject}"] entry with a reason is required`,
          );
        } else if (kind === 'git' && !/^[0-9a-f]{40}$/.test(pkg.source.commit ?? '')) {
          violation(pkg, 'git dependency is not pinned by a commit (40 hex)');
        }
      }
      if (kind === 'registry-default' || kind === 'tarball' || kind === 'file') {
        const integrity =
          context.lock.kind === 'yarn-berry'
            ? SourceRule.checksumProblem(pkg.integrity, context.lock.cacheKey, pkg.conditions)
            : SourceRule.integrityProblem(pkg.integrity);
        if (integrity !== undefined) {
          violation(pkg, integrity);
        }
      }
    }
    if (implicit.length > 0) {
      findings.push({
        rule: 'source',
        verdict: 'unverified',
        path: context.lock.path,
        subject: `${implicit.length} packages`,
        reason: `packages without a URL in the lockfile are installed from the install registry, and it is set neither in the project .npmrc nor in sources.defaultRegistry: ${implicit.slice(0, 5).join(', ')}${implicit.length > 5 ? ' …' : ''}`,
      });
    }
    findings.push(
      ...AllowEntries.audit('source', 'sources', section?.allow, context.configPath, (subject) =>
        nonRegistry.has(subject),
      ),
    );
    return { findings, checked: context.lock.packages.length };
  }

  /**
   * The identity of a source allowance: `name@source`, git without the commit (a change of the
   * commit is the same source), an archive by URL, `file:` of an archive or a directory,
   * `link:` of the link target. Credentials from the URL are not part of the identity: the identity
   * is printed in the report and written into deps-guard.json.
   */
  public static subjectOf(pkg: LockedPackage): string {
    const { kind, url } = pkg.source;
    const where =
      kind === 'directory'
        ? `file:${(url ?? '').replace(/^file:/i, '')}`
        : kind === 'link'
          ? `link:${url ?? ''}`
          : SourceRule.withoutCredentials(url ?? kind);
    return `${pkg.name}@${where}`;
  }

  /**
   * A URL under one of the registries: the same scheme, host (a dot at the end of the host name
   * does not count) and port, the path with the registry path prefix, without credentials. A path with
   * an encoded `/` or `\` (`..%2f`) is not under the registry: a server or a proxy
   * can decode it into a step above the prefix.
   */
  public static inRegistries(url: string, registries: readonly URL[]): boolean {
    if (!URL.canParse(url)) {
      return false;
    }
    const target = new URL(url);
    if (/%2f|%5c|\\/i.test(target.pathname)) {
      return false;
    }
    return registries.some((registry) => {
      const prefix = registry.pathname.endsWith('/') ? registry.pathname : `${registry.pathname}/`;
      return (
        target.protocol === registry.protocol &&
        SourceRule.host(target) === SourceRule.host(registry) &&
        (target.pathname === registry.pathname || target.pathname.startsWith(prefix)) &&
        target.username === '' &&
        target.password === ''
      );
    });
  }

  private static host(url: URL): string {
    return `${url.hostname.replace(/\.$/, '')}:${url.port}`;
  }

  /** Project `.npmrc`/`.yarnrc` registries: outside the list is a violation; from an environment variable, not verified. */
  private static declarationFindings(
    declared: readonly RegistryDeclaration[],
    registries: readonly URL[],
  ): Finding[] {
    return declared.flatMap((entry): Finding[] => {
      const place = { rule: 'source' as const, path: entry.path, line: entry.line, subject: entry.key };
      if (entry.value.includes('${')) {
        return [
          {
            ...place,
            verdict: 'unverified',
            reason: `the install registry is taken from an environment variable (${entry.value}): the gate does not see it`,
          },
        ];
      }
      return SourceRule.inRegistries(entry.value, registries)
        ? []
        : [
            {
              ...place,
              verdict: 'violation',
              reason: `the install registry ${SourceRule.display(entry.value)} is not in sources.registries: packages without a URL in the lockfile are installed from it`,
            },
          ];
    });
  }

  private static withoutCredentials(url: string): string {
    if (!URL.canParse(url)) {
      return url;
    }
    const parsed = new URL(url);
    // For ssh/git the user (`git@`) is part of the address, not credentials; credentials occur in http(s).
    if (!/^https?:$/i.test(parsed.protocol) || (parsed.username === '' && parsed.password === '')) {
      return url;
    }
    parsed.username = '';
    parsed.password = '';
    return parsed.toString();
  }

  /** The URL for a message, without credentials (in `.npmrc` they may be right in the URL). */
  private static display(url: string): string {
    if (!URL.canParse(url)) {
      return url;
    }
    const parsed = new URL(url);
    if (parsed.username !== '' || parsed.password !== '') {
      parsed.username = '';
      parsed.password = '';
      return `${parsed.toString()} (credentials in the URL hidden)`;
    }
    return url;
  }

  /**
   * integrity is a list of SRI tokens `algorithm-base64[?options]`. What counts is a
   * sha256/384/512 token with valid base64 of exactly the hash length (32/48/64 bytes):
   * a token without a hash or with a truncated hash is dropped by the manager, which installs the archive
   * without verification.
   */
  private static integrityProblem(integrity: string | undefined): string | undefined {
    const tokens = (integrity ?? '')
      .trim()
      .split(/\s+/)
      .filter((token) => token !== '');
    if (tokens.length === 0) {
      return 'no integrity: the archive contents are not verified against a recorded hash';
    }
    if (tokens.some((token) => SourceRule.isStrongToken(token))) {
      return undefined;
    }
    const algorithms = tokens.map((token) => token.split('-')[0]);
    return algorithms.some((algorithm) => algorithm !== undefined && algorithm in SourceRule.DIGEST_BYTES)
      ? `integrity without a valid sha256/384/512 hash ("${tokens.join(' ').slice(0, 60)}"): the manager drops such a token and does not verify the archive`
      : `integrity only ${algorithms.join(', ')}: a weak hash (sha512 is required)`;
  }

  /**
   * yarn 2+ checksum: the sha512 of the archive in the cache (128 hex), in yarn 4.1+ with the
   * `cacheKey/` prefix. yarn does not verify a prefix other than the current `__metadata.cacheKey`
   * at all (measured on yarn 4.0.2: a replaced hash with the `9/` prefix,
   * the install succeeded), so such a checksum is no checksum.
   */
  private static checksumProblem(
    checksum: string | undefined,
    cacheKey: string | undefined,
    conditions: string | undefined,
  ): string | undefined {
    if (checksum === undefined || checksum.trim() === '') {
      return conditions === undefined
        ? 'no checksum: yarn does not verify the archive against a recorded hash'
        : `no checksum for a platform package (${conditions}): on a matching platform yarn installs it without verification; add the platform to supportedArchitectures in .yarnrc.yml and reinstall`;
    }
    const match = /^(?:([^/\s]+)\/)?([0-9a-f]{128})$/.exec(checksum.trim());
    if (match === null) {
      return `checksum "${checksum.slice(0, 40)}" is not sha512 (128 hex)`;
    }
    if (match[1] !== undefined && match[1] !== cacheKey) {
      return `checksum with the prefix "${match[1]}" while __metadata.cacheKey is "${cacheKey ?? ''}": yarn does not verify such a checksum`;
    }
    return undefined;
  }

  /** `checksumBehavior` in .yarnrc.yml is not `throw`: yarn installs the archive even on a hash mismatch. */
  private static checksumBehavior(root: string): Finding[] {
    const document = YarnrcYml.read(root);
    const settings = YarnrcYml.settings(document);
    if (!Object.hasOwn(settings, 'checksumBehavior') || settings.checksumBehavior === 'throw') {
      return [];
    }
    const line = document?.lineOf(settings, 'checksumBehavior');
    return [
      {
        rule: 'source',
        verdict: 'violation',
        path: YarnrcYml.FILE,
        ...(line === undefined ? {} : { line }),
        subject: 'checksumBehavior',
        reason: `checksumBehavior: ${valueText(settings.checksumBehavior)} — yarn does not stop the install on a checksum mismatch (throw or no key is required)`,
      },
    ];
  }

  private static readonly DIGEST_BYTES: Readonly<Record<string, number>> = Object.freeze({
    sha256: 32,
    sha384: 48,
    sha512: 64,
  });

  private static isStrongToken(token: string): boolean {
    const match = /^(sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})(?:\?[\x21-\x7e]*)?$/.exec(token);
    if (match === null) {
      return false;
    }
    const digest = match[2] as string;
    return (
      digest.length % 4 === 0 &&
      Buffer.from(digest, 'base64').length === SourceRule.DIGEST_BYTES[match[1] as string]
    );
  }
}
