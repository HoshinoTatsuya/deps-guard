import { PackageOrigin } from '../lockfile/package-origin';
import type { RangeKind } from '../types/range-kind.type';

/**
 * The kind of a version specifier in package.json: `exact` is one version; floating ones are
 * {@link RangeKind}; `protocol` is not a registry range by
 * {@link PackageOrigin.fromSpecifier} (`workspace:`, `file:`, git in any
 * form, including `ssh://` and `git@host:`, a URL, a path; the source is judged by the source
 * rule); `unknown` is not
 * parsed (always forbidden: what is not parsed does not count as exact). For `npm:` and
 * `jsr:` the target range is judged (`npm:foo@^1` is `caret`).
 */
export class SpecifierKind {
  public static of(specifier: string): RangeKind | 'exact' | 'protocol' | 'unknown' {
    const spec = specifier.trim();
    if (/^(?:npm|jsr):/i.test(spec)) {
      const range = PackageOrigin.rangeOf(spec);
      if (range === undefined || /^(?:npm|jsr):/i.test(range)) {
        return 'unknown';
      }
      return range === '' ? 'tag' : SpecifierKind.of(range);
    }
    // Not a registry range: the same decision as for the source: git, a URL, a path, a protocol.
    if (PackageOrigin.fromSpecifier(spec).kind !== 'registry-default') {
      return 'protocol';
    }
    if (spec === '' || /^(?:\*|x|X)$/.test(spec)) {
      return 'any';
    }
    if (spec.includes('||') || / - /.test(spec) || /^(?:[<>]=?|=\s)/.test(spec) || /\s/.test(spec)) {
      return 'comparator';
    }
    if (spec.startsWith('^')) {
      return 'caret';
    }
    if (spec.startsWith('~')) {
      return 'tilde';
    }
    if (/^=?v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(spec)) {
      return 'exact';
    }
    if (/^=?v?\d+(?:\.(?:\d+|[xX*]))?(?:\.(?:\d+|[xX*]))?$/.test(spec)) {
      return 'x-range';
    }
    if (/^[A-Za-z][\w.-]*$/.test(spec)) {
      return 'tag';
    }
    return 'unknown';
  }
}
