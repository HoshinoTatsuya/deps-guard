import { EditDistance } from '../names/edit-distance';
import { PopularPackages } from '../names/popular-packages';
import { SimilarName } from '../names/similar-name';
import { RuleContextOf } from '../testing/rule-context-of';
import { TempDir } from '../testing/temp-dir';
import { TyposquattingRule } from './typosquatting.rule';

const REASON = 'a legitimate team package, the name matched a popular one by chance';
const POPULAR = PopularPackages.load(PopularPackages.BUILTIN);

describe('EditDistance', () => {
  it.each([
    ['lodash', 'lodash', 0],
    ['lodash', 'lodahs', 1],
    ['lodash', 'lodas', 1],
    ['lodash', 'lodashh', 1],
    ['express', 'exprss', 1],
    ['react', 'preact', 1],
    ['abc', 'xyz', 3],
  ])('%s ↔ %s = %d', (a, b, expected) => {
    expect(EditDistance.between(a, b, 5)).toBe(expected);
  });

  it('early exit: more than the limit gives the limit + 1', () => {
    expect(EditDistance.between('aaaaaaaa', 'bbbbbbbb', 2)).toBe(3);
    expect(EditDistance.between('a', 'abcdef', 2)).toBe(3);
  });
});

describe('SimilarName', () => {
  const similar = new SimilarName(POPULAR);

  it.each([
    ['lodahs', 'edit distance 1 to "lodash"'],
    ['expresss', 'edit distance 1 to "express"'],
    ['cross_env', 'mixed separators or case with "cross-env"'],
    ['Lodash', 'mixed separators or case with "lodash"'],
    ['crossenv', 'mixed separators or case with "cross-env"'],
    ['env-cross', 'reordered name parts of "cross-env"'],
    ['@babell/preset-env', 'scope substitution: "@babel/preset-env"'],
    ['@types-x/node', 'scope substitution: "@types/node"'],
    ['@typess/node', 'scope substitution: "@types/node"'],
    ['@babell/anything', 'scope looks like the popular "@babel"'],
    ['webpack-cIi', 'edit distance 1 to "webpack-cli"'],
  ])('%s — %s', (name, reason) => {
    expect(similar.reasons(name)).toContain(reason);
  });

  it.each([
    'lodash',
    '@types/node',
    'left-pad',
    'ms',
    'mz',
    'qs',
    'my-company-utils',
    '@acme/core',
    'pg-types',
    'node-types',
    '@types/nodee',
    // Reordering inside a popular scope is not a substitution: only Babel publishes into @babel.
    '@babel/env-preset',
    '@aws-sdk/client-ses',
    '@angular-devkit/schematics-cli',
    'safer-buffer',
    'through',
    'trough',
  ])('%s does not look similar (popular itself, short, far or inside a popular scope)', (name) => {
    expect(similar.reasons(name)).toEqual([]);
  });

  it('the built-in list did not degenerate', () => {
    expect(POPULAR.length).toBeGreaterThan(300);
    expect(new Set(POPULAR).size).toBe(POPULAR.length);
  });
});

describe('TyposquattingRule', () => {
  it('a similar name in the tree and in direct dependencies is a violation with the place; an allowance lifts it; an extra allowance is stale', () => {
    const outcome = TyposquattingRule.run(
      RuleContextOf.make({
        lock: RuleContextOf.lock([
          RuleContextOf.pkg('lodash', '4.17.21'),
          RuleContextOf.pkg('lodahs', '1.0.0', undefined, { line: 7 }),
        ]),
        manifests: [RuleContextOf.manifest({ dependencies: { expresss: '1.0.0', crossenv: '1.0.0' } })],
        config: { typosquatting: { allow: { crossenv: REASON, chalk: REASON } } },
      }),
    );
    expect(
      outcome.findings.map((finding) => [finding.verdict, finding.subject, finding.path, finding.line]),
    ).toEqual([
      ['violation', 'expresss', 'package.json', 3],
      ['violation', 'lodahs', 'pnpm-lock.yaml', 7],
      ['stale', 'typosquatting.allow["chalk"]', 'deps-guard.json', undefined],
    ]);
    expect(outcome.checked).toBe(4);
  });

  it('a custom list: an empty or broken one is not read (a check against an empty list is always green)', () => {
    const dir = TempDir.create({ 'popular.json': JSON.stringify({ names: [] }) });
    try {
      const outcome = TyposquattingRule.run(
        RuleContextOf.make({
          popular: () => PopularPackages.load(`${dir}/popular.json`),
          config: { typosquatting: { popularFile: 'popular.json' } },
        }),
      );
      expect(outcome.findings.map((finding) => finding.verdict)).toEqual(['broken']);
    } finally {
      TempDir.remove(dir);
    }
  });
});

describe('TyposquattingRule: npm: alias', () => {
  it('the alias target is judged, not the key', () => {
    const outcome = TyposquattingRule.run(
      RuleContextOf.make({
        manifests: [
          RuleContextOf.manifest({ dependencies: { lodash: 'npm:lodahs@1.0.0', lodahs2: 'npm:lodash@4' } }),
        ],
      }),
    );
    expect(outcome.findings.map((finding) => finding.subject)).toEqual(['lodahs']);
  });
});
