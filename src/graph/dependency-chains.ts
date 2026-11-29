import { DirectDependencies } from '../project/direct-dependencies';
import type { ChainRoot } from '../types/chain-root.type';
import type { DependencyChain } from '../types/dependency-chain.type';
import type { Lockfile } from '../types/lockfile.type';
import type { Manifest } from '../types/manifest.type';

/**
 * Chains "direct dependency → … → package" over the lockfile edges
 * (`LockedPackage.dependencies`). The starts are the direct dependencies of the projects
 * resolved by the parser (`LockedDirect.target`, pnpm config dependencies);
 * yarn 1 does not store direct dependencies: they are taken from the package.json of the projects
 * and found by the entry selector `name@specifier`.
 *
 * The search is a reverse breadth-first walk from the wanted package: each start gets the
 * shortest chain, the time is linear in the number of edges.
 */
export class DependencyChains {
  private readonly parents = new Map<string, Set<string>>();

  private readonly roots: ChainRoot[];

  private constructor(lock: Lockfile, manifests: readonly Manifest[]) {
    for (const pkg of lock.packages) {
      for (const child of pkg.dependencies ?? []) {
        const set = this.parents.get(child) ?? new Set<string>();
        set.add(pkg.key);
        this.parents.set(child, set);
      }
    }
    this.roots = DependencyChains.rootsOf(lock, manifests);
  }

  public static of(lock: Lockfile, manifests: readonly Manifest[]): DependencyChains {
    return new DependencyChains(lock, manifests);
  }

  /** The shortest chain from each start from which package `key` is reachable; short ones first. */
  public chainsTo(key: string): DependencyChain[] {
    const next = new Map<string, string | undefined>([[key, undefined]]);
    const queue = [key];
    for (let at = 0; at < queue.length; at += 1) {
      const current = queue[at] as string;
      for (const parent of this.parents.get(current) ?? []) {
        if (!next.has(parent)) {
          next.set(parent, current);
          queue.push(parent);
        }
      }
    }
    const chains: DependencyChain[] = [];
    for (const root of this.roots) {
      if (!next.has(root.key)) {
        continue;
      }
      const keys: string[] = [];
      for (let step: string | undefined = root.key; step !== undefined; step = next.get(step)) {
        keys.push(step);
      }
      chains.push({ root, keys });
    }
    return chains.sort(
      (a, b) =>
        a.keys.length - b.keys.length ||
        a.root.importer.localeCompare(b.root.importer) ||
        a.root.name.localeCompare(b.root.name),
    );
  }

  private static rootsOf(lock: Lockfile, manifests: readonly Manifest[]): ChainRoot[] {
    const roots: ChainRoot[] = [];
    if (lock.importers !== undefined) {
      for (const [importer, directs] of Object.entries(lock.importers)) {
        // yarn 2+ writes direct dependencies as one list: the field comes from the project's package.json.
        const manifest = lock.directFieldsMerged
          ? manifests.find((candidate) => candidate.importer === importer)
          : undefined;
        const fields = new Map(
          manifest === undefined ? [] : DirectDependencies.of(manifest).map((dep) => [dep.name, dep.field]),
        );
        for (const [name, direct] of Object.entries(directs)) {
          if (direct.target !== undefined) {
            roots.push({ importer, field: fields.get(name) ?? direct.field, name, key: direct.target });
          }
        }
      }
    } else {
      // yarn 1: the entry key is its selectors joined with ", ".
      const bySelector = new Map<string, string>();
      for (const pkg of lock.packages) {
        for (const selector of pkg.key.split(', ')) {
          bySelector.set(selector, pkg.key);
        }
      }
      for (const manifest of manifests) {
        for (const dep of DirectDependencies.of(manifest)) {
          const key = bySelector.get(`${dep.name}@${dep.specifier}`);
          if (key !== undefined) {
            roots.push({ importer: manifest.importer, field: dep.field, name: dep.name, key });
          }
        }
      }
    }
    for (const [name, config] of Object.entries(lock.configDependencies ?? {})) {
      if (config.target !== undefined) {
        roots.push({ importer: '.', field: 'configDependencies', name, key: config.target });
      }
    }
    return roots;
  }
}
