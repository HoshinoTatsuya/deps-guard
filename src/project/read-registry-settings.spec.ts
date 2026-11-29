import { InputUnreadableError } from '../input-unreadable.error';
import { TempDir } from '../testing/temp-dir';
import { ReadRegistrySettings } from './read-registry-settings';

describe('ReadRegistrySettings', () => {
  let dir: string;

  beforeEach(() => {
    dir = TempDir.create();
  });

  afterEach(() => {
    TempDir.remove(dir);
  });

  it('registry and @scope:registry from .npmrc with the scope, the path and the line; other keys (tokens) are not', () => {
    TempDir.write(dir, {
      '.npmrc': [
        '//r.example/:_authToken=npm_SECRET',
        'registry=https://r.example/',
        '@corp:registry=https://corp.example/',
        'x@corp:registry=https://evil.example/',
        '@corp:registryX=https://evil.example/',
        '@corp:registry:extra=https://evil.example/',
        'registry-x=https://evil.example/',
        '',
      ].join('\n'),
    });
    expect(ReadRegistrySettings.read(dir, 'npm')).toEqual([
      { key: 'registry', scope: undefined, value: 'https://r.example/', path: '.npmrc', line: 2 },
      { key: '@corp:registry', scope: '@corp', value: 'https://corp.example/', path: '.npmrc', line: 3 },
    ]);
  });

  it('.yarnrc is read only for yarn', () => {
    TempDir.write(dir, {
      '.yarnrc': 'registry "https://y.example/"\n',
      '.npmrc': 'registry=https://n.example/\n',
    });
    expect(ReadRegistrySettings.read(dir, 'npm').map((entry) => entry.path)).toEqual(['.npmrc']);
    expect(ReadRegistrySettings.read(dir, 'pnpm').map((entry) => entry.path)).toEqual(['.npmrc']);
    expect(ReadRegistrySettings.read(dir, 'yarn').map((entry) => [entry.path, entry.value])).toEqual([
      ['.npmrc', 'https://n.example/'],
      ['.yarnrc', 'https://y.example/'],
    ]);
  });

  it('yarn 2+: registries only from .yarnrc.yml (npmRegistryServer, npmScopes); it does not read .npmrc and .yarnrc', () => {
    TempDir.write(dir, {
      '.npmrc': 'registry=https://n.example/\n',
      '.yarnrc': 'registry "https://y.example/"\n',
      '.yarnrc.yml':
        'npmRegistryServer: "https://b.example/"\nnpmScopes:\n  corp:\n    npmRegistryServer: "https://corp.example/"\n    npmAlwaysAuth: true\n  plain:\n    npmAlwaysAuth: true\n',
    });
    expect(ReadRegistrySettings.read(dir, 'yarn-berry')).toEqual([
      {
        key: 'npmRegistryServer',
        scope: undefined,
        value: 'https://b.example/',
        path: '.yarnrc.yml',
        line: 1,
      },
      {
        key: 'npmScopes.corp.npmRegistryServer',
        scope: '@corp',
        value: 'https://corp.example/',
        path: '.yarnrc.yml',
        line: 4,
      },
    ]);
  });

  it.each([
    ['an empty URL', 'npmRegistryServer:\n'],
    ['npmScopes not a mapping', 'npmScopes: [a]\n'],
    ['a scope not a mapping', 'npmScopes:\n  corp: x\n'],
  ])('yarn 2+: %s is refused', (_name, text) => {
    TempDir.write(dir, { '.yarnrc.yml': text });
    expect(() => ReadRegistrySettings.read(dir, 'yarn-berry')).toThrow(InputUnreadableError);
  });
});
