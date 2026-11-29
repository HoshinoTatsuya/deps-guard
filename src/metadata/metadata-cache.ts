import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { PackageMetadata } from '../types/package-metadata.type';

/**
 * The registry metadata cache in the repository: `{ "<name>": { "time": { "<version>":
 * "<ISO>" }, "versions": { "<version>": { "hasInstallScript": true } } } }`,
 * a subset of the npm registry document. Written by `deps-guard metadata`, and
 * the gate reads it without the network: the check in CI is reproducible and does not depend on the registry.
 */
export class MetadataCache {
  public static read(root: string, file: string): Map<string, PackageMetadata> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(resolve(root, file), 'utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new Error(`metadata cache ${file} could not be read: ${(error as Error).message}`);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error(`metadata cache ${file}: expected an object "name → metadata"`);
    }
    return MetadataCache.fromObject(parsed as Record<string, unknown>, file);
  }

  public static fromObject(value: Record<string, unknown>, label: string): Map<string, PackageMetadata> {
    const result = new Map<string, PackageMetadata>();
    for (const [name, entry] of Object.entries(value)) {
      const body = entry as { time?: unknown; versions?: unknown } | null;
      const valid =
        typeof body === 'object' &&
        body !== null &&
        (body.time === undefined || MetadataCache.isRecord(body.time)) &&
        (body.versions === undefined || MetadataCache.isRecord(body.versions));
      if (!valid) {
        throw new Error(`metadata cache ${label}: entry "${name}" — expected time and versions objects`);
      }
      result.set(name, body as PackageMetadata);
    }
    return result;
  }

  private static isRecord(value: unknown): boolean {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}
