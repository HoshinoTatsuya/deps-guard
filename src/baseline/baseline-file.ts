import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { DependencyIdentity } from '../project/dependency-identity';
import { DirectDependencies } from '../project/direct-dependencies';
import type { Manifest } from '../types/manifest.type';
import type { YamlObject } from '../types/yaml-object.type';

/**
 * The baseline file: `{ "dependencies": ["name", …] }`, the identities of the direct
 * dependencies of all package.json files of the project ({@link DependencyIdentity}: the
 * registry package name, for an `npm:` alias the target name, for a package not from a registry
 * `name@source`) and pnpm config dependencies at the moment of recording. Written by `deps-guard baseline`;
 * dependencies new relative to it require a reason entry.
 */
export class BaselineFile {
  public static read(root: string, file: string): Set<string> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(resolve(root, file), 'utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new Error(`baseline ${file} could not be read: ${(error as Error).message}`);
    }
    const list = (parsed as { dependencies?: unknown } | null)?.dependencies;
    if (!Array.isArray(list) || list.some((name) => typeof name !== 'string')) {
      throw new Error(`baseline ${file}: expected { "dependencies": [names] }`);
    }
    return new Set(list as string[]);
  }

  /** The baseline file text for the current package.json files (sorted, without repeats). */
  public static render(
    manifests: readonly Manifest[],
    configDependencies: readonly string[] = [],
    pnpmSettings: YamlObject = Object.create(null),
  ): string {
    const names = [
      ...new Set([
        ...manifests.flatMap((manifest) =>
          DirectDependencies.of(manifest).map((dep) =>
            DependencyIdentity.of(dep.name, dep.specifier, manifest.importer, pnpmSettings),
          ),
        ),
        ...configDependencies,
      ]),
    ];
    return `${JSON.stringify({ dependencies: names.sort() }, null, 2)}\n`;
  }

  public static write(
    root: string,
    file: string,
    manifests: readonly Manifest[],
    configDependencies: readonly string[] = [],
    pnpmSettings: YamlObject = Object.create(null),
  ): void {
    // An absolute path as is: join would glue it to the root.
    writeFileSync(resolve(root, file), BaselineFile.render(manifests, configDependencies, pnpmSettings));
  }
}
