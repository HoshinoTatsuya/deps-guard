import { FakeRegistry } from '../testing/fake-registry';
import { RuleContextOf } from '../testing/rule-context-of';
import { FetchMetadata } from './fetch-metadata';

jest.setTimeout(20_000);

describe('FetchMetadata', () => {
  let registry: FakeRegistry;

  beforeEach(async () => {
    registry = await FakeRegistry.start(
      {
        '/ms': {
          time: { '2.1.2': '2019-01-01T00:00:00.000Z', '2.1.3': '2020-12-31T00:00:00.000Z' },
          versions: { '2.1.2': {}, '2.1.3': { scripts: { test: 'x' } } },
        },
        '/@s%2fhooked': {
          time: { '1.0.0': '2026-11-14T00:00:00.000Z' },
          versions: { '1.0.0': { scripts: { postinstall: 'node build.js' } } },
        },
        '/gyp': { time: { '1.0.0': '2020-01-01T00:00:00.000Z' }, versions: { '1.0.0': { gypfile: true } } },
      },
      ['/slow'],
    );
  });

  afterEach(async () => {
    await registry.stop();
  });

  it('only tree versions; the script flag from scripts and gypfile; 404 and a hung one go to errors, not to the cache', async () => {
    const result = await FetchMetadata.run({
      registry: registry.url,
      timeoutMs: 300,
      authorization: 'Bearer spec-only',
      packages: [
        RuleContextOf.pkg('ms', '2.1.3'),
        RuleContextOf.pkg('@s/hooked', '1.0.0', {
          kind: 'tarball',
          url: `${registry.url}@s/hooked/-/hooked-1.0.0.tgz`,
        }),
        RuleContextOf.pkg('gyp', '1.0.0'),
        RuleContextOf.pkg('missing', '1.0.0'),
        RuleContextOf.pkg('slow', '1.0.0'),
        RuleContextOf.pkg('g', '1.0.0', { kind: 'git', url: 'https://g/g' }),
      ],
    });
    expect(result.metadata).toEqual({
      ms: {
        time: { '2.1.3': '2020-12-31T00:00:00.000Z' },
        versions: { '2.1.3': { hasInstallScript: false } },
      },
      '@s/hooked': {
        time: { '1.0.0': '2026-11-14T00:00:00.000Z' },
        versions: { '1.0.0': { hasInstallScript: true } },
      },
      gyp: {
        time: { '1.0.0': '2020-01-01T00:00:00.000Z' },
        versions: { '1.0.0': { hasInstallScript: true } },
      },
    });
    expect(result.errors).toEqual(['missing: registry answered 404', expect.stringMatching(/^slow: /)]);
    expect(new Set(registry.requests.map((request) => request.url))).toEqual(
      new Set(['/ms', '/@s%2fhooked', '/gyp', '/missing', '/slow']),
    );
    expect(new Set(registry.requests.map((request) => request.headers.authorization))).toEqual(
      new Set(['Bearer spec-only']),
    );
  });

  it('a lockfile version missing from the registry document is an error, not an empty cache entry', async () => {
    const result = await FetchMetadata.run({
      registry: registry.url,
      timeoutMs: 2000,
      packages: [
        RuleContextOf.pkg('ms', '9.9.9'),
        RuleContextOf.pkg('ms', '2.1.3'),
        RuleContextOf.pkg('gyp', '0.0.1'),
      ],
    });
    expect(result.metadata).toEqual({
      ms: {
        time: { '2.1.3': '2020-12-31T00:00:00.000Z' },
        versions: { '2.1.3': { hasInstallScript: false } },
      },
    });
    expect(result.errors).toEqual([
      expect.stringMatching(/^gyp: the registry document has no versions 0\.0\.1/),
      expect.stringMatching(/^ms: the registry document has no versions 9\.9\.9/),
    ]);
  });

  it('a scoped package from its own registry, an archive from the registry by its URL; Authorization only to the default registry', async () => {
    const corp = await FakeRegistry.start({
      '/@corp%2fx': { time: { '1.0.0': '2021-01-01T00:00:00.000Z' }, versions: { '1.0.0': {} } },
      '/tar': { time: { '1.0.0': '2022-01-01T00:00:00.000Z' }, versions: { '1.0.0': {} } },
    });
    try {
      const result = await FetchMetadata.run({
        registry: registry.url,
        scopeRegistries: { '@corp': corp.url },
        authorization: 'Bearer default-only',
        timeoutMs: 2000,
        packages: [
          RuleContextOf.pkg('@corp/x', '1.0.0'),
          RuleContextOf.pkg('tar', '1.0.0', { kind: 'tarball', url: `${corp.url}tar/-/tar-1.0.0.tgz` }),
          RuleContextOf.pkg('ms', '2.1.3'),
          RuleContextOf.pkg('odd', '1.0.0', { kind: 'tarball', url: 'https://cdn.example/odd.tgz' }),
        ],
      });
      expect(Object.keys(result.metadata).sort()).toEqual(['@corp/x', 'ms', 'tar']);
      expect(result.metadata['@corp/x']?.time).toEqual({ '1.0.0': '2021-01-01T00:00:00.000Z' });
      expect(result.errors).toEqual([
        expect.stringMatching(/^odd@1\.0\.0: archive URL .* is not in the registry layout/),
      ]);
      expect(corp.requests.map((request) => [request.url, request.headers.authorization]).sort()).toEqual([
        ['/@corp%2fx', undefined],
        ['/tar', undefined],
      ]);
      expect(registry.requests.map((request) => [request.url, request.headers.authorization])).toEqual([
        ['/ms', 'Bearer default-only'],
      ]);
    } finally {
      await corp.stop();
    }
  });

  it('one package from two registries is an error, not the data of one of them', async () => {
    const result = await FetchMetadata.run({
      registry: registry.url,
      timeoutMs: 2000,
      packages: [
        RuleContextOf.pkg('ms', '2.1.3'),
        RuleContextOf.pkg('ms', '2.1.2', { kind: 'tarball', url: 'http://127.0.0.1:9/ms/-/ms-2.1.2.tgz' }),
      ],
    });
    expect(result.metadata).toEqual({});
    expect(result.errors).toEqual([
      expect.stringMatching(/^ms: the package is installed from several registries/),
    ]);
    expect(registry.requests).toEqual([]);
  });

  /**
   * Credentials in the registry URL (`https://user:pass@…` from .npmrc): `fetch` does not accept such a
   * URL (a TypeError for every package). The credentials are not used and
   * go nowhere: Authorization is set by DEPS_GUARD_REGISTRY_AUTH.
   */
  it('credentials in the registry URL: a request without them, not a TypeError; the credentials do not get into the answer', async () => {
    const withCredentials = registry.url.replace('http://', 'http://user:s3cret@');
    const result = await FetchMetadata.run({
      registry: withCredentials,
      timeoutMs: 2000,
      packages: [RuleContextOf.pkg('ms', '2.1.3')],
    });
    expect(result.errors).toEqual([]);
    expect(result.metadata.ms?.time).toEqual({ '2.1.3': '2020-12-31T00:00:00.000Z' });
    expect(registry.requests.map((request) => [request.url, request.headers.authorization])).toEqual([
      ['/ms', undefined],
    ]);
    const denied = await FetchMetadata.run({
      registry: withCredentials,
      timeoutMs: 2000,
      packages: [RuleContextOf.pkg('missing', '1.0.0')],
    });
    expect(denied.errors).toEqual(['missing: registry answered 404']);
    expect(JSON.stringify(denied)).not.toContain('s3cret');
  });

  it('a scoped archive with %2F in uppercase is in the registry layout', async () => {
    const result = await FetchMetadata.run({
      registry: 'http://127.0.0.1:9/',
      timeoutMs: 2000,
      packages: [
        RuleContextOf.pkg('@s/hooked', '1.0.0', {
          kind: 'tarball',
          url: `${registry.url}@s%2Fhooked/-/hooked-1.0.0.tgz`,
        }),
      ],
    });
    expect(result.errors).toEqual([]);
    expect(result.metadata['@s/hooked']?.versions).toEqual({ '1.0.0': { hasInstallScript: true } });
  });
});
