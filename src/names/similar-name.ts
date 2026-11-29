import { EditDistance } from './edit-distance';

/**
 * Whether a name looks like a popular one, and how: mixing `-`/`_`/`.` and case,
 * reordering name parts, a scope substitution (`@types-x/node`, `@typess/node`),
 * a small edit distance. The distance threshold grows with length: short names
 * (`ms`, `qs`) have dozens of neighbours at distance 1, and they are legitimate.
 */
export class SimilarName {
  private readonly exact: ReadonlySet<string>;
  private readonly bySeparators = new Map<string, string[]>();
  private readonly byTokens = new Map<string, string[]>();
  private readonly scopesOfBare = new Map<string, string[]>();
  private readonly scopes = new Set<string>();

  public constructor(private readonly popular: readonly string[]) {
    this.exact = new Set(popular);
    for (const name of popular) {
      SimilarName.push(this.bySeparators, SimilarName.squash(name), name);
      const tokens = SimilarName.tokenKey(name);
      if (tokens !== undefined) {
        SimilarName.push(this.byTokens, tokens, name);
      }
      const scoped = SimilarName.splitScope(name);
      if (scoped) {
        SimilarName.push(this.scopesOfBare, scoped.bare, scoped.scope);
        this.scopes.add(scoped.scope);
      }
    }
  }

  /** Similarity reasons; empty means the name is popular itself or looks like nothing. */
  public reasons(name: string): string[] {
    if (this.exact.has(name)) {
      return [];
    }
    // A scope in the npm registry belongs to its owner: only the owner publishes into a popular scope,
    // so neighbours inside it (`@aws-sdk/client-sso` next to `client-s3`) are not a substitution.
    const own = SimilarName.splitScope(name);
    if (own && this.scopes.has(own.scope)) {
      return [];
    }
    const reasons: string[] = [];
    for (const target of this.bySeparators.get(SimilarName.squash(name)) ?? []) {
      reasons.push(`mixed separators or case with "${target}"`);
    }
    const tokens = SimilarName.tokenKey(name);
    if (tokens !== undefined) {
      for (const target of this.byTokens.get(tokens) ?? []) {
        if (SimilarName.squash(target) !== SimilarName.squash(name)) {
          reasons.push(`reordered name parts of "${target}"`);
        }
      }
    }
    const scoped = own;
    if (scoped) {
      for (const scope of this.scopes) {
        if (SimilarName.scopeLike(scoped.scope, scope)) {
          const sameBare = (this.scopesOfBare.get(scoped.bare) ?? []).includes(scope);
          reasons.push(
            sameBare
              ? `scope substitution: "@${scope}/${scoped.bare}"`
              : `scope looks like the popular "@${scope}"`,
          );
        }
      }
    }
    if (reasons.length === 0) {
      const limit = SimilarName.limit(name);
      for (const target of limit > 0 ? this.popular : []) {
        const distance = EditDistance.between(name, target, limit);
        if (distance > 0 && distance <= limit && SimilarName.limit(target) > 0) {
          reasons.push(`edit distance ${distance} to "${target}"`);
        }
      }
    }
    return reasons;
  }

  /** The distance threshold by the name length without the scope: < 5 gives 0, 5–9 gives 1, from 10 gives 2. */
  private static limit(name: string): number {
    const bare = SimilarName.splitScope(name)?.bare ?? name;
    return bare.length < 5 ? 0 : bare.length < 10 ? 1 : 2;
  }

  private static scopeLike(candidate: string, popular: string): boolean {
    if (candidate.length < 3) {
      return false;
    }
    return (
      EditDistance.between(candidate, popular, 1) <= 1 ||
      candidate.startsWith(`${popular}-`) ||
      candidate.startsWith(`${popular}_`) ||
      candidate.endsWith(`-${popular}`) ||
      SimilarName.squash(candidate) === SimilarName.squash(popular)
    );
  }

  private static squash(name: string): string {
    return name.toLowerCase().replace(/[-_.]/g, '');
  }

  /**
   * The reordering key: the scope as is and the sorted parts of the name without the scope.
   * The scope is not part of the parts: `pg-types` is a legitimate package, not a reordering of
   * `@types/pg` (measured on lockfiles: the only false positive).
   */
  private static tokenKey(name: string): string | undefined {
    const scoped = SimilarName.splitScope(name);
    const tokens = (scoped?.bare ?? name)
      .toLowerCase()
      .split(/[-_.]/)
      .filter((token) => token !== '');
    return tokens.length >= 2 ? `${scoped?.scope ?? ''}|${[...tokens].sort().join(' ')}` : undefined;
  }

  private static splitScope(name: string): { scope: string; bare: string } | undefined {
    const match = /^@([^/]+)\/(.+)$/.exec(name);
    return match?.[1] !== undefined && match[2] !== undefined
      ? { scope: match[1], bare: match[2] }
      : undefined;
  }

  private static push(map: Map<string, string[]>, key: string, value: string): void {
    const list = map.get(key);
    if (list) {
      list.push(value);
    } else {
      map.set(key, [value]);
    }
  }
}
