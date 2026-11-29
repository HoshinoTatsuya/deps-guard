import { RuleContextOf } from '../testing/rule-context-of';
import { TempDir } from '../testing/temp-dir';
import type { LockedPackage } from '../types/locked-package.type';
import { SourceRule } from './source.rule';

const REASON = 'a fork with a fix that is not in the author release yet';
const SHA = '0123456789abcdef0123456789abcdef01234567';
const STRONG = `sha512-${'A'.repeat(86)}==`;
const REGISTRIES = ['https://registry.npmjs.org/', 'http://npm.internal.example/npm/'];

const run = (
  packages: LockedPackage[],
  sources: Record<string, unknown> = {},
): Array<[string, string, string]> =>
  SourceRule.run(
    RuleContextOf.make({
      lock: RuleContextOf.lock(packages),
      config: {
        sources: { registries: REGISTRIES, defaultRegistry: 'https://registry.npmjs.org/', ...sources },
      },
    }),
  ).findings.map((finding) => [finding.verdict, finding.subject, finding.reason]);

describe('SourceRule', () => {
  it('the default registry and archives of allowed registries give no findings', () => {
    expect(
      run([
        RuleContextOf.pkg('a', '1.0.0'),
        RuleContextOf.pkg('b', '1.0.0', {
          kind: 'tarball',
          url: 'https://registry.npmjs.org/b/-/b-1.0.0.tgz',
        }),
        RuleContextOf.pkg('c', '1.0.0', {
          kind: 'tarball',
          url: 'http://npm.internal.example/npm/c/-/c-1.0.0.tgz',
        }),
        RuleContextOf.pkg(
          'ws',
          'link:packages/ws',
          { kind: 'link', url: 'packages/ws' },
          { integrity: undefined },
        ),
      ]),
    ).toEqual([]);
  });

  it.each([
    ['a host continuation', 'https://registry.npmjs.org.evil.example/x/-/x-1.tgz'],
    ['credentials in the URL', 'https://user:pw@registry.npmjs.org/x/-/x-1.tgz'],
    ['a token without a password in the URL', 'https://token@registry.npmjs.org/x/-/x-1.tgz'],
    ['a neighbouring path', 'http://npm.internal.example/npm-evil/x-1.tgz'],
    ['another scheme', 'http://registry.npmjs.org/x/-/x-1.tgz'],
    ['a foreign host', 'https://codeload.github.com/u/x/tar.gz/main'],
    ['an encoded "/" in the path', 'http://npm.internal.example/npm/..%2Fevil/x-1.tgz'],
    ['an encoded "\\" in the path', 'http://npm.internal.example/npm/..%5cevil/x-1.tgz'],
  ])(
    'an archive not from a registry (%s) is a violation; credentials from the URL do not get into the message',
    (_name, url) => {
      const findings = run([RuleContextOf.pkg('x', '1.0.0', { kind: 'tarball', url })]);
      expect(findings).toEqual([
        ['violation', 'x@1.0.0', expect.stringMatching(/^archive not from an allowed registry: /)],
      ]);
      expect(findings[0]?.[2]).not.toMatch(/pw@|token@/);
    },
  );

  it('a dot at the end of the host name is the same registry', () => {
    expect(
      run([
        RuleContextOf.pkg('x', '1.0.0', { kind: 'tarball', url: 'https://registry.npmjs.org./x/-/x-1.tgz' }),
      ]),
    ).toEqual([]);
  });

  it('a package from bundleDependencies has no URL and integrity of its own, judged with the parent', () => {
    expect(
      run([
        RuleContextOf.pkg(
          'inner',
          '1.0.0',
          { kind: 'bundled', url: 'node_modules/a' },
          { integrity: undefined },
        ),
      ]),
    ).toEqual([]);
  });

  it('a link: a directory "..x" inside the repository is not outward; a Windows drive is outward', () => {
    expect(
      run([
        RuleContextOf.pkg('in', 'link:..x/y', { kind: 'link', url: '..x/y' }, { integrity: undefined }),
        RuleContextOf.pkg('win', 'link:C:/x', { kind: 'link', url: 'C:/x' }, { integrity: undefined }),
        RuleContextOf.pkg('up', 'link:..', { kind: 'link', url: '..' }, { integrity: undefined }),
      ]).map(([verdict, subject]) => [verdict, subject]),
    ).toEqual([
      ['violation', 'win@link:C:/x'],
      ['violation', 'up@link:..'],
    ]);
  });

  it('an install registry from the project .npmrc: outside the list is a violation; from a variable not verified; tokens are not read', () => {
    const dir = TempDir.create({
      '.npmrc': [
        '//evil.example/:_authToken=token-secret',
        'registry=https://evil.example/',
        '@corp:registry=http://npm.internal.example/npm/',
        `@env:registry=${'$'}{CORP_REGISTRY}`,
        '',
      ].join('\n'),
    });
    try {
      const outcome = SourceRule.run(
        RuleContextOf.make({
          root: dir,
          lock: RuleContextOf.lock([RuleContextOf.pkg('a', '1.0.0'), RuleContextOf.pkg('@corp/b', '1.0.0')]),
          config: { sources: { registries: REGISTRIES } },
        }),
      );
      expect(
        outcome.findings.map((finding) => [finding.verdict, finding.subject, finding.path, finding.line]),
      ).toEqual([
        ['violation', 'registry', '.npmrc', 2],
        ['unverified', '@env:registry', '.npmrc', 4],
      ]);
      expect(JSON.stringify(outcome)).not.toContain('secret');
    } finally {
      TempDir.remove(dir);
    }
  });

  it('a registry by scope and by default: a package without a URL is judged by its install registry', () => {
    const dir = TempDir.create({ '.npmrc': '@corp:registry=https://evil.example/\n' });
    try {
      const outcome = SourceRule.run(
        RuleContextOf.make({
          root: dir,
          lock: RuleContextOf.lock([RuleContextOf.pkg('plain', '1.0.0')]),
          config: { sources: { registries: REGISTRIES } },
        }),
      );
      expect(outcome.findings.map((finding) => [finding.verdict, finding.subject])).toEqual([
        ['violation', '@corp:registry'],
        ['unverified', '1 packages'],
      ]);
    } finally {
      TempDir.remove(dir);
    }
  });

  it('yarn: a registry from .yarnrc is an install registry too', () => {
    const dir = TempDir.create({ '.yarnrc': 'registry "https://evil.example/"\n' });
    try {
      const findings = SourceRule.run(
        RuleContextOf.make({
          root: dir,
          lock: RuleContextOf.lock([], { kind: 'yarn', path: 'yarn.lock' }),
          config: { sources: { registries: REGISTRIES } },
        }),
      ).findings;
      expect(findings.map((finding) => [finding.verdict, finding.subject, finding.path])).toEqual([
        ['violation', 'registry', '.yarnrc'],
      ]);
    } finally {
      TempDir.remove(dir);
    }
  });

  /**
   * yarn 1 with `registry` in both files takes `.yarnrc` (probe: `yarn config get
   * registry` 1.22.22). The reading order does not affect the verdict: each entry
   * is judged against sources.registries by itself, and from the list only "whether a
   * registry is set" is taken; `deps-guard metadata` takes the last one, `.yarnrc`.
   */
  it('yarn: registry in .npmrc and .yarnrc: each is judged, the foreign one is named in its file in any order', () => {
    for (const [npmrc, yarnrc, bad] of [
      [REGISTRIES[0], 'https://evil.example/', '.yarnrc'],
      ['https://evil.example/', REGISTRIES[0], '.npmrc'],
    ] as const) {
      const dir = TempDir.create({ '.npmrc': `registry=${npmrc}\n`, '.yarnrc': `registry "${yarnrc}"\n` });
      try {
        const findings = SourceRule.run(
          RuleContextOf.make({
            root: dir,
            lock: RuleContextOf.lock([], { kind: 'yarn', path: 'yarn.lock' }),
            config: { sources: { registries: REGISTRIES } },
          }),
        ).findings;
        expect(findings.map((finding) => [finding.verdict, finding.subject, finding.path])).toEqual([
          ['violation', 'registry', bad],
        ]);
      } finally {
        TempDir.remove(dir);
      }
    }
  });

  it('git, file, directory, a link outward, an unrecognised one are a violation without an allowance', () => {
    const findings = run([
      RuleContextOf.pkg(
        'g',
        '1.0.0',
        { kind: 'git', url: 'https://github.com/u/g', commit: SHA },
        { integrity: undefined },
      ),
      RuleContextOf.pkg('f', '1.0.0', { kind: 'file', url: 'file:vendor/f.tgz' }),
      RuleContextOf.pkg(
        'd',
        'file:vendor/d',
        { kind: 'directory', url: 'vendor/d' },
        { integrity: undefined },
      ),
      RuleContextOf.pkg('l', 'link:../out', { kind: 'link', url: '../out' }, { integrity: undefined }),
      RuleContextOf.pkg('u', '1.0.0', { kind: 'unknown', url: 'type: variations' }),
    ]);
    expect(findings.map(([verdict, subject]) => [verdict, subject])).toEqual([
      ['violation', 'g@1.0.0'],
      ['violation', 'f@1.0.0'],
      ['violation', 'd@file:vendor/d'],
      ['violation', 'l@link:../out'],
      ['violation', 'u@1.0.0'],
    ]);
  });

  it('a source allowance: git with a commit gives no finding; git without a commit is a violation; the allowance does not cancel integrity', () => {
    const findings = run(
      [
        RuleContextOf.pkg(
          'g',
          '1.0.0',
          { kind: 'git', url: 'https://github.com/u/g', commit: SHA },
          { integrity: undefined },
        ),
        RuleContextOf.pkg(
          'h',
          '1.0.0',
          { kind: 'git', url: 'https://github.com/u/h', commit: 'main' },
          { integrity: undefined },
        ),
        RuleContextOf.pkg('f', '1.0.0', { kind: 'file', url: 'file:vendor/f.tgz' }, { integrity: undefined }),
      ],
      {
        allow: {
          'g@https://github.com/u/g': REASON,
          'h@https://github.com/u/h': REASON,
          'f@file:vendor/f.tgz': REASON,
        },
      },
    );
    expect(findings).toEqual([
      ['violation', 'h@1.0.0', 'git dependency is not pinned by a commit (40 hex)'],
      ['violation', 'f@1.0.0', expect.stringContaining('no integrity')],
    ]);
  });

  it('no integrity and only sha1 are violations; sha1 next to sha512 is not', () => {
    const findings = run([
      RuleContextOf.pkg('none', '1.0.0', { kind: 'registry-default' }, { integrity: undefined }),
      RuleContextOf.pkg('weak', '1.0.0', { kind: 'registry-default' }, { integrity: 'sha1-abc=' }),
      RuleContextOf.pkg('both', '1.0.0', { kind: 'registry-default' }, { integrity: `sha1-abc= ${STRONG}` }),
    ]);
    expect(findings.map(([, subject, reason]) => [subject, reason.slice(0, 18)])).toEqual([
      ['none@1.0.0', 'no integrity: the '],
      ['weak@1.0.0', 'integrity only sha'],
    ]);
  });

  it.each([
    ['sha512 without a hash', 'sha512-'],
    ['sha512 with a truncated hash', 'sha512-AAAA'],
    ['sha512 with a hash of sha256 length', `sha512-${'A'.repeat(43)}=`],
    ['sha256 with a hash of sha512 length', `sha256-${'A'.repeat(86)}==`],
    ['not base64', `sha512-${'!'.repeat(86)}==`],
    ['extra characters after the hash', `sha512-${'A'.repeat(86)}==x`],
    [
      'base64 without padding (not the canonical form: a string comparison will not match)',
      `sha512-${'A'.repeat(86)}`,
    ],
    ['only spaces', '   '],
    ['a garbage token next to an empty one', 'sha512- garbage'],
  ])('integrity without a valid strong token (%s) is a violation', (_name, integrity) => {
    const findings = run([RuleContextOf.pkg('x', '1.0.0', { kind: 'registry-default' }, { integrity })]);
    expect(findings).toEqual([['violation', 'x@1.0.0', expect.stringMatching(/integrity/)]]);
  });

  it.each([
    ['sha512', STRONG],
    ['sha384', `sha384-${'A'.repeat(64)}`],
    ['sha256', `sha256-${'A'.repeat(43)}=`],
    ['with SRI options', `${STRONG}?foo`],
    ['next to garbage', `garbage sha512- ${STRONG}`],
  ])('a valid strong token (%s) gives no finding', (_name, integrity) => {
    expect(run([RuleContextOf.pkg('x', '1.0.0', { kind: 'registry-default' }, { integrity })])).toEqual([]);
  });

  it('a source allowance is by URL: the same package from another URL is not covered by the allowance', () => {
    const pkg = (url: string) =>
      RuleContextOf.pkg('g', '1.0.0', { kind: 'git', url, commit: SHA }, { integrity: undefined });
    const allow = { allow: { 'g@https://github.com/u/g': REASON } };
    expect(run([pkg('https://github.com/u/g')], allow)).toEqual([]);
    expect(run([pkg('https://evil.example/u/g')], allow)).toEqual([
      ['violation', 'g@1.0.0', expect.stringContaining('sources.allow["g@https://evil.example/u/g"]')],
      ['stale', 'sources.allow["g@https://github.com/u/g"]', expect.stringContaining('stale')],
    ]);
    expect(run([pkg('https://github.com/u/g')], { allow: { g: REASON } })).toEqual([
      ['violation', 'g@1.0.0', expect.stringContaining('not a registry')],
      ['stale', 'sources.allow["g"]', expect.stringContaining('stale')],
    ]);
  });

  it('the allowance identity has no credentials from the URL', () => {
    const findings = run([
      RuleContextOf.pkg('x', '1.0.0', { kind: 'tarball', url: 'https://user:pw@evil.example/x.tgz' }),
    ]);
    expect(findings[0]?.[2]).toContain('sources.allow["x@https://evil.example/x.tgz"]');
    expect(findings[0]?.[2]).not.toMatch(/pw/);
    const ssh = run([
      RuleContextOf.pkg(
        's',
        '1.0.0',
        { kind: 'git', url: 'ssh://git@g.example/u/s.git', commit: SHA },
        { integrity: undefined },
      ),
    ]);
    expect(ssh[0]?.[2]).toContain('sources.allow["s@ssh://git@g.example/u/s.git"]');
  });

  it('without defaultRegistry packages without a URL are not verified in one finding; the default registry outside the list is a violation', () => {
    const packages = [RuleContextOf.pkg('a', '1.0.0'), RuleContextOf.pkg('b', '1.0.0')];
    const unverified = SourceRule.run(
      RuleContextOf.make({
        lock: RuleContextOf.lock(packages),
        config: { sources: { registries: REGISTRIES } },
      }),
    );
    expect(unverified.findings.map((finding) => [finding.verdict, finding.subject])).toEqual([
      ['unverified', '2 packages'],
    ]);
    const outside = SourceRule.run(
      RuleContextOf.make({
        lock: RuleContextOf.lock(packages),
        config: { sources: { registries: REGISTRIES, defaultRegistry: 'https://mirror.example/' } },
      }),
    );
    expect(outside.findings.map((finding) => [finding.verdict, finding.subject])).toEqual([
      ['violation', 'sources.defaultRegistry'],
    ]);
  });

  it('a registry without "/" at the end: a neighbouring path with the same start does not pass', () => {
    const findings = SourceRule.run(
      RuleContextOf.make({
        lock: RuleContextOf.lock([
          RuleContextOf.pkg('ok', '1.0.0', {
            kind: 'tarball',
            url: 'http://npm.internal.example/npm/ok/-/ok-1.0.0.tgz',
          }),
          RuleContextOf.pkg('evil', '1.0.0', {
            kind: 'tarball',
            url: 'http://npm.internal.example/npm-evil/x-1.tgz',
          }),
        ]),
        config: { sources: { registries: ['http://npm.internal.example/npm'] } },
      }),
    ).findings;
    expect(findings.map((finding) => finding.subject)).toEqual(['evil@1.0.0']);
  });

  it('an empty registry list allows no archive', () => {
    const findings = SourceRule.run(
      RuleContextOf.make({
        lock: RuleContextOf.lock([
          RuleContextOf.pkg('b', '1.0.0', { kind: 'tarball', url: 'https://registry.npmjs.org/b.tgz' }),
        ]),
        config: {},
      }),
    ).findings;
    expect(findings.map((finding) => finding.verdict)).toEqual(['violation']);
  });

  it('an allowance for a registry package is stale', () => {
    expect(run([RuleContextOf.pkg('a', '1.0.0')], { allow: { a: REASON } })).toEqual([
      ['stale', 'sources.allow["a"]', expect.stringContaining('stale')],
    ]);
  });

  describe('yarn 2+: checksum', () => {
    const HEX = 'b'.repeat(128);
    const berry = (integrity: string | undefined, conditions?: string) =>
      SourceRule.run(
        RuleContextOf.make({
          lock: RuleContextOf.lock(
            [RuleContextOf.pkg('x', '1.0.0', { kind: 'registry-default' }, { integrity, conditions })],
            { kind: 'yarn-berry', path: 'yarn.lock', cacheKey: '10c0' },
          ),
          config: { sources: { registries: REGISTRIES, defaultRegistry: 'https://registry.npmjs.org/' } },
        }),
      ).findings.map((finding) => finding.reason);

    it.each([
      ['without a prefix', HEX],
      ['with the prefix of the current cacheKey', `10c0/${HEX}`],
    ])('%s gives no finding', (_name, checksum) => {
      expect(berry(checksum)).toEqual([]);
    });

    it.each([
      ['none', undefined, /^no checksum: yarn does not verify/],
      ['empty', '', /^no checksum/],
      ['a foreign cacheKey prefix', `9/${HEX}`, /prefix "9"/],
      ['truncated', 'b'.repeat(127), /not sha512/],
      ['SRI instead of hex', `sha512-${'A'.repeat(86)}==`, /not sha512/],
      ['uppercase', 'B'.repeat(128), /not sha512/],
    ])('%s is a violation', (_name, checksum, reason) => {
      expect(berry(checksum)).toEqual([expect.stringMatching(reason)]);
    });

    it('a platform package without checksum is a violation with a hint about supportedArchitectures', () => {
      expect(berry(undefined, 'os=linux & cpu=x64')).toEqual([
        expect.stringContaining('supportedArchitectures'),
      ]);
    });
  });
});
