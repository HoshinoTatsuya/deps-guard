import { InputUnreadableError } from '../input-unreadable.error';
import { TempDir } from '../testing/temp-dir';
import { LoadConfig } from './load-config';

const FULL = {
  lockfile: 'pnpm-lock.yaml',
  disabled: { freshness: 'no registry metadata in the isolated network' },
  newDependencies: { baseline: { gitRef: 'origin/main' }, allow: { a: 'reason' } },
  installScripts: { allow: {}, othersBlockedBy: 'npm ci --ignore-scripts in CI' },
  sources: {
    registries: ['https://registry.npmjs.org/'],
    defaultRegistry: 'https://registry.npmjs.org/',
    allow: {},
  },
  typosquatting: { popularFile: 'popular.json', allow: {} },
  freshness: { minAgeDays: 3, metadataFile: 'meta.json', allow: {} },
  floatingRanges: { forbid: ['caret', 'tag'], fields: ['devDependencies'], allow: {} },
  bannedPackages: [
    { name: 'old-orm', reason: 'replaced by another library, going back is forbidden' },
    { name: '@scope/legacy.kit', reason: 'deprecated, the replacement is already in the project' },
    { name: 'JSONStream', reason: 'an old registry name with capitals is a name too' },
  ],
};

const BANNED_REASON = 'replaced by another library, going back is forbidden';

describe('LoadConfig', () => {
  it('a full configuration is accepted as is', () => {
    expect(LoadConfig.validate(FULL)).toEqual(FULL);
  });

  it.each([
    ['an unknown section', { source: {} }, 'unknown key "source"'],
    ['an unknown section key', { sources: { registry: [] } }, 'unknown key "registry"'],
    ['an unknown rule in disabled', { disabled: { everything: 'x' } }, 'unknown key "everything"'],
    [
      'disabling the reading of inputs',
      { disabled: { input: 'the inputs need not be read, the rules are enough' } },
      'unknown key "input"',
    ],
    ['a registry that is not http(s)', { sources: { registries: ['ftp://x/'] } }, 'expected an http(s) URL'],
    ['registries not an array', { sources: { registries: 'https://x/' } }, 'expected an array'],
    [
      'a base with two keys',
      { newDependencies: { baseline: { gitRef: 'a', file: 'b' } } },
      'exactly one key',
    ],
    ['a negative threshold', { freshness: { minAgeDays: -1 } }, 'non-negative'],
    ['an unknown range kind', { floatingRanges: { forbid: ['caret', 'loose'] } }, 'expected an array of'],
    ['a reason that is not a string', { typosquatting: { allow: { x: 1 } } }, 'expected a non-empty string'],
    ['a root that is not an object', [], 'expected an object'],
    [
      'bannedPackages not an array',
      { bannedPackages: { 'old-orm': BANNED_REASON } },
      'expected an array of { name, reason } entries',
    ],
    ['a ban without a reason', { bannedPackages: [{ name: 'old-orm' }] }, 'bannedPackages[0].reason'],
    ['a ban with an empty reason', { bannedPackages: [{ name: 'old-orm', reason: '   ' }] }, 'a ban reason'],
    [
      'a ban with a short reason',
      { bannedPackages: [{ name: 'old-orm', reason: 'not needed' }] },
      'at least 30',
    ],
    ['a ban without a name', { bannedPackages: [{ reason: BANNED_REASON }] }, 'bannedPackages[0].name'],
    [
      'a name with a version',
      { bannedPackages: [{ name: 'old-orm@1.0.0', reason: BANNED_REASON }] },
      'registry package name',
    ],
    [
      'a name with a range',
      { bannedPackages: [{ name: 'old-orm ^1', reason: BANNED_REASON }] },
      'registry package name',
    ],
    [
      'a scope without a name',
      { bannedPackages: [{ name: '@scope', reason: BANNED_REASON }] },
      'registry package name',
    ],
    [
      'a scope with a capital letter',
      { bannedPackages: [{ name: '@Scope/x', reason: BANNED_REASON }] },
      'registry package name',
    ],
    [
      'a name starting with a dot',
      { bannedPackages: [{ name: '.hidden', reason: BANNED_REASON }] },
      'registry package name',
    ],
    [
      'a name as a path',
      { bannedPackages: [{ name: '../x', reason: BANNED_REASON }] },
      'registry package name',
    ],
    ['an empty name', { bannedPackages: [{ name: '', reason: BANNED_REASON }] }, 'registry package name'],
    [
      'a name that is not a string',
      { bannedPackages: [{ name: 1, reason: BANNED_REASON }] },
      'registry package name',
    ],
    [
      'a name longer than 214',
      { bannedPackages: [{ name: 'x'.repeat(215), reason: BANNED_REASON }] },
      'registry package name',
    ],
    [
      'an entry that is not an object',
      { bannedPackages: ['old-orm'] },
      'bannedPackages[0]: expected an object',
    ],
    [
      'an extra entry key',
      { bannedPackages: [{ name: 'old-orm', reason: BANNED_REASON, version: '1' }] },
      'unknown key "version"',
    ],
    [
      'a repeated name',
      {
        bannedPackages: [
          { name: 'old-orm', reason: BANNED_REASON },
          { name: 'old-orm', reason: BANNED_REASON },
        ],
      },
      'bannedPackages[1].name: "old-orm" is already in the list',
    ],
  ])('%s is refused', (_name, value, message) => {
    expect(() => LoadConfig.validate(value)).toThrow(InputUnreadableError);
    expect(() => LoadConfig.validate(value)).toThrow(message);
  });

  it('an empty ban list and a name of exactly 214 characters are accepted', () => {
    expect(LoadConfig.validate({ bannedPackages: [] })).toEqual({ bannedPackages: [] });
    const longest = { bannedPackages: [{ name: 'x'.repeat(214), reason: BANNED_REASON }] };
    expect(LoadConfig.validate(longest)).toEqual(longest);
  });

  it('no file or broken JSON is refused, not default values', () => {
    const dir = TempDir.create();
    try {
      expect(() => LoadConfig.fromRoot(dir)).toThrow('configuration not read');
      TempDir.write(dir, { 'deps-guard.json': '{' });
      expect(() => LoadConfig.fromRoot(dir)).toThrow('not JSON');
      TempDir.write(dir, { 'deps-guard.json': '{}' });
      expect(LoadConfig.fromRoot(dir)).toEqual({});
    } finally {
      TempDir.remove(dir);
    }
  });
});
