import { deepFreeze } from '../deep-freeze';

/**
 * Gate rules. `input` is not a supply rule but the result of reading the inputs: a lockfile,
 * package.json and the configuration that could not be read are a gate refusal, not a
 * skipped check.
 */
export const RULE = {
  'new-dependency': { title: 'A new direct dependency only with a reason entry' },
  'install-script': {
    title: 'Install scripts only for allowed packages, and the manager configuration forbids the rest',
  },
  source: { title: 'Packages only from allowed registries, with integrity' },
  typosquatting: { title: 'Names do not look like popular packages' },
  freshness: { title: 'Versions were published no later than the freshness threshold' },
  'floating-range': { title: 'Direct dependencies without floating ranges' },
  'lock-mismatch': { title: 'package.json and the lockfile agree' },
  'banned-package': {
    title: 'No banned packages in the tree (direct, transitive, peer, optional, under an alias)',
  },
  input: { title: 'Gate inputs were read: configuration, lockfile, package.json' },
} as const;

deepFreeze(RULE);
