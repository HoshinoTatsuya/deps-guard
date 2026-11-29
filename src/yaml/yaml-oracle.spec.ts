import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadAll } from 'js-yaml';

import { TempDir } from '../testing/temp-dir';
import { YamlSubset } from './yaml-subset';

/**
 * The gate's parser against BOTH manager parsers: js-yaml (pnpm before 11)
 * live, pnpm 12 (its own parser, reads a scalar by the field type) by the recording of
 * `scripts/record-pnpm12-yaml.cjs` (`pnpm config list` on every input, without
 * the network and with an isolated HOME). Everything the gate accepted must read the same
 * as for every manager that accepted the input; an input the managers
 * read differently must be rejected by the gate.
 */
interface OracleCase {
  readonly text: string;
  /** Settings pnpm 12 read from the file; `null` means pnpm 12 refused. */
  readonly pnpm12: Record<string, unknown> | null;
}

const oracle = JSON.parse(readFileSync(join(TempDir.FIXTURES, 'yaml-oracle', 'pnpm12.json'), 'utf8')) as {
  pnpm: string;
  cases: OracleCase[];
};

const normalize = (value: unknown): unknown => {
  if (typeof value === 'number') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map(normalize);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, normalize((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
};

const attempt = (read: () => unknown): { value: unknown } | undefined => {
  try {
    return { value: read() };
  } catch {
    return undefined;
  }
};

const gate = (text: string) => attempt(() => normalize(YamlSubset.parse(text).value));
const jsYaml = (text: string) =>
  attempt(() => normalize(loadAll(text).filter((value) => value !== null && value !== undefined)[0] ?? null));

describe('YamlSubset against js-yaml and pnpm 12', () => {
  it('the recording was made by pnpm 12, the sample did not degenerate: there are accepted, rejected and pnpm 12 refusals', () => {
    expect(oracle.pnpm).toMatch(/^12\./);
    const accepted = oracle.cases.filter((entry) => gate(entry.text) !== undefined);
    expect(accepted.length).toBeGreaterThanOrEqual(20);
    expect(oracle.cases.length - accepted.length).toBeGreaterThanOrEqual(20);
    expect(oracle.cases.filter((entry) => entry.pnpm12 === null).length).toBeGreaterThanOrEqual(8);
  });

  it.each(oracle.cases.map((entry) => [JSON.stringify(entry.text), entry] as const))(
    '%s: what the gate accepted reads as for every manager that accepted it',
    (_name, entry) => {
      const mine = gate(entry.text);
      if (mine === undefined) {
        return;
      }
      const js = jsYaml(entry.text);
      if (js !== undefined) {
        expect(mine.value).toEqual(js.value);
      }
      if (entry.pnpm12 !== null) {
        const read = (mine.value ?? {}) as Record<string, unknown>;
        for (const [key, value] of Object.entries(entry.pnpm12)) {
          expect({ key, value: read[key] }).toEqual({ key, value: normalize(value) });
        }
      }
    },
  );

  it('an input both js-yaml and pnpm 12 read, but differently, is rejected by the gate', () => {
    const conflicting = oracle.cases.filter((entry) => {
      const js = jsYaml(entry.text);
      if (js === undefined || entry.pnpm12 === null) {
        return false;
      }
      const read = (js.value ?? {}) as Record<string, unknown>;
      return Object.entries(entry.pnpm12).some(
        ([key, value]) => JSON.stringify(read[key]) !== JSON.stringify(normalize(value)),
      );
    });
    expect(conflicting.length).toBeGreaterThanOrEqual(5);
    expect(conflicting.filter((entry) => gate(entry.text) !== undefined).map((entry) => entry.text)).toEqual(
      [],
    );
  });
});
