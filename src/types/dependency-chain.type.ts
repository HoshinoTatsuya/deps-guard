import type { ChainRoot } from './chain-root.type';

/** A path from a direct dependency of a project to a tree package: package keys in order, the last one is the wanted one. */
export interface DependencyChain {
  readonly root: ChainRoot;
  readonly keys: readonly string[];
}
