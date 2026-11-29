import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The list of popular packages for the similar name check. The built-in one is
 * the package's `data/popular-packages.json`; a custom one is the project's `typosquatting.popularFile`
 * (the same `{ "names": [...] }` format). An empty or broken list is
 * refused: a check against an empty list is always green.
 */
export class PopularPackages {
  public static readonly BUILTIN = join(__dirname, '..', '..', 'data', 'popular-packages.json');

  public static load(path: string): string[] {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new Error(`popular package list ${path} could not be read: ${(error as Error).message}`);
    }
    const names = (parsed as { names?: unknown } | null)?.names;
    if (
      !Array.isArray(names) ||
      names.length === 0 ||
      names.some((name) => typeof name !== 'string' || name === '')
    ) {
      throw new Error(`popular package list ${path}: expected { "names": [non-empty names] }`);
    }
    return names as string[];
  }
}
