import { symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { InputUnreadableError } from '../input-unreadable.error';
import { TempDir } from '../testing/temp-dir';
import { WorkspaceDirs } from './workspace-dirs';

const DIRS = [
  'packages/a',
  'packages/b',
  'packages/b/test/fixture',
  'packages/@scope/c',
  'packages/.hidden',
  'apps/web',
  'apps/web/node_modules/dep',
  'tools/deep/nested/x',
  'docs',
];

describe('WorkspaceDirs', () => {
  it.each([
    [['packages/*'], ['packages/a', 'packages/b']],
    [['packages/**'], ['packages/a', 'packages/b', 'packages/@scope/c']],
    [['packages/@scope/*'], ['packages/@scope/c']],
    [['./apps/*/'], ['apps/web']],
    [['**'], ['packages/a', 'packages/b', 'packages/@scope/c', 'apps/web', 'tools/deep/nested/x', 'docs']],
    [['packages/?'], ['packages/a', 'packages/b']],
    [['packages/*', '!packages/b'], ['packages/a']],
    [['tools/**/x'], ['tools/deep/nested/x']],
    [['.', 'docs'], ['docs']],
  ])('pnpm %j', (patterns, expected) => {
    expect(WorkspaceDirs.match('pnpm', patterns, DIRS)).toEqual(expected);
  });

  it('for npm and yarn test/ is not excluded, node_modules always is', () => {
    expect(WorkspaceDirs.match('yarn', ['packages/**'], DIRS)).toEqual([
      'packages/a',
      'packages/b',
      'packages/b/test/fixture',
      'packages/@scope/c',
    ]);
    expect(WorkspaceDirs.match('npm', ['apps/**'], DIRS)).toEqual(['apps/web']);
  });

  it('patterns: pnpm uses packages, npm and yarn use workspaces (an array or { packages })', () => {
    expect(WorkspaceDirs.patterns('pnpm', { workspaces: ['x/*'] }, { packages: ['p/*'] })).toEqual(['p/*']);
    expect(WorkspaceDirs.patterns('npm', { workspaces: ['x/*'] }, { packages: ['p/*'] })).toEqual(['x/*']);
    expect(
      WorkspaceDirs.patterns('yarn', { workspaces: { packages: ['y/*'], nohoist: ['**'] } }, {}),
    ).toEqual(['y/*']);
    expect(WorkspaceDirs.patterns('yarn', {}, {})).toEqual([]);
  });

  it.each([
    ['{a,b}', ['packages/{a,b}']],
    ['[ab]', ['packages/[ab]']],
    ['extglob', ['packages/@(a|b)']],
    ['not a list', 'packages/*'],
    ['not a string', [1]],
    ['empty', ['']],
  ])('a pattern outside the subset (%s) is refused, not "nothing matched"', (_name, workspaces) => {
    expect(() => WorkspaceDirs.patterns('npm', { workspaces }, {})).toThrow(InputUnreadableError);
  });

  it('on disk: directories with package.json, including hidden ones (as in the git file list), without node_modules and .git', () => {
    const dir = TempDir.create({
      'package.json': '{}',
      'packages/a/package.json': '{}',
      'packages/b/readme.md': 'x',
      'packages/b/inner/package.json': '{}',
      'node_modules/x/package.json': '{}',
      '.git/y/package.json': '{}',
      '.cache/y/package.json': '{}',
    });
    try {
      expect(WorkspaceDirs.onDisk(dir)).toEqual({
        dirs: ['.cache/y', 'packages/a', 'packages/b/inner'],
        unread: [],
      });
    } finally {
      TempDir.remove(dir);
    }
    expect(WorkspaceDirs.fromFiles(['package.json', 'packages/a/package.json', 'packages/a/x.json'])).toEqual(
      ['packages/a'],
    );
  });

  it.each([
    ['leaving the root', '../x/*'],
    ['an absolute path', '/abs/*'],
    ['a Windows drive', 'C:/x/*'],
    ['a backslash', 'packages\\*'],
    ['leaving the root in an exclusion', '!../x'],
  ])('pattern %s is refused', (_name, pattern) => {
    expect(() => WorkspaceDirs.patterns('npm', { workspaces: [pattern] }, {})).toThrow(InputUnreadableError);
  });

  it('an explicit segment starting with "." enters a hidden directory, "*" and "**" do not', () => {
    const dirs = ['.tools/a', 'packages/.x', 'packages/a'];
    expect(WorkspaceDirs.match('yarn', ['.tools/*'], dirs)).toEqual(['.tools/a']);
    expect(WorkspaceDirs.match('yarn', ['**'], dirs)).toEqual(['packages/a']);
    expect(WorkspaceDirs.match('yarn', ['packages/.x'], dirs)).toEqual(['packages/.x']);
  });

  it('a directory link and a directory deeper than MAX_DEPTH are "not read" if a pattern reaches them', () => {
    const deep = Array.from({ length: WorkspaceDirs.MAX_DEPTH + 1 }, (_, i) => `d${i}`).join('/');
    const dir = TempDir.create({
      'package.json': '{}',
      'real/p/package.json': '{}',
      [`${deep}/package.json`]: '{}',
    });
    try {
      symlinkSync(join(dir, 'real'), join(dir, 'linked'));
      const disk = WorkspaceDirs.onDisk(dir);
      expect(disk.unread).toEqual([
        deep
          .split('/')
          .slice(0, WorkspaceDirs.MAX_DEPTH + 1)
          .join('/'),
        'linked',
      ]);
      expect(disk.dirs).toEqual(['real/p']);
      expect(WorkspaceDirs.reachable('pnpm', ['linked/*'], disk.unread)).toEqual(['linked']);
      expect(WorkspaceDirs.reachable('pnpm', ['**'], disk.unread)).toEqual(disk.unread);
      expect(WorkspaceDirs.reachable('pnpm', ['real/*', 'd0/x/*'], disk.unread)).toEqual([]);
      expect(WorkspaceDirs.reachable('pnpm', ['!linked/*'], disk.unread)).toEqual([]);
    } finally {
      TempDir.remove(dir);
    }
  });
});
