import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DEPENDENCY_FIELDS } from '../constants/dependency-fields.constant';
import { MIN_REASON_LENGTH } from '../constants/min-reason-length.constant';
import { RANGE_KINDS } from '../constants/range-kinds.constant';
import { RULE } from '../constants/rule.constant';
import { InputUnreadableError } from '../input-unreadable.error';
import { ReasonLength } from '../rules/reason-length';
import type { DepsGuardConfig } from '../types/deps-guard-config.type';
import { valueText } from '../value-text';

/**
 * Reading and checking `deps-guard.json`. Without the file it is refused: default
 * values would judge someone else's repository by someone else's registries. An unknown key is
 * refused: a typo in a section name would silently turn a rule off.
 */
export class LoadConfig {
  public static readonly FILE = 'deps-guard.json';

  private static readonly SECTIONS: Readonly<Record<string, readonly string[]>> = {
    newDependencies: ['baseline', 'allow'],
    installScripts: ['allow', 'othersBlockedBy'],
    sources: ['registries', 'defaultRegistry', 'allow'],
    typosquatting: ['popularFile', 'allow'],
    freshness: ['minAgeDays', 'metadataFile', 'allow'],
    floatingRanges: ['forbid', 'fields', 'allow'],
  };

  public static fromRoot(root: string): DepsGuardConfig {
    let text: string;
    try {
      text = readFileSync(join(root, LoadConfig.FILE), 'utf8');
    } catch (error) {
      throw new InputUnreadableError(LoadConfig.FILE, `configuration not read (${(error as Error).message})`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new InputUnreadableError(LoadConfig.FILE, `not JSON: ${(error as Error).message}`);
    }
    return LoadConfig.validate(parsed);
  }

  /** Checking the configuration shape; the error is {@link InputUnreadableError}. */
  public static validate(value: unknown): DepsGuardConfig {
    const fail = (detail: string): never => {
      throw new InputUnreadableError(LoadConfig.FILE, detail);
    };
    const config = LoadConfig.object(value, 'root', fail);
    LoadConfig.keys(
      config,
      'root',
      ['lockfile', 'disabled', ...Object.keys(LoadConfig.SECTIONS), 'bannedPackages'],
      fail,
    );
    if (config.lockfile !== undefined) {
      LoadConfig.string(config.lockfile, 'lockfile', fail);
    }
    if (config.disabled !== undefined) {
      const disabled = LoadConfig.object(config.disabled, 'disabled', fail);
      // `input` is not a rule but reading the inputs: it cannot be "disabled", the key would silently do nothing.
      LoadConfig.keys(
        disabled,
        'disabled',
        Object.keys(RULE).filter((rule) => rule !== 'input'),
        fail,
      );
      for (const [rule, reason] of Object.entries(disabled)) {
        LoadConfig.string(reason, `disabled.${rule}`, fail);
      }
    }
    for (const [section, allowed] of Object.entries(LoadConfig.SECTIONS)) {
      if (config[section] === undefined) {
        continue;
      }
      const body = LoadConfig.object(config[section], section, fail);
      LoadConfig.keys(body, section, allowed, fail);
      if (body.allow !== undefined) {
        const allow = LoadConfig.object(body.allow, `${section}.allow`, fail);
        for (const [subject, reason] of Object.entries(allow)) {
          LoadConfig.string(reason, `${section}.allow["${subject}"]`, fail);
        }
      }
    }
    LoadConfig.validateSections(config, fail);
    LoadConfig.bannedPackages(config.bannedPackages, fail);
    return config as DepsGuardConfig;
  }

  /**
   * A registry package name: `x` or `@scope/x`, without a version or range, no longer than
   * 214 characters, not starting with `.`/`_`; uppercase only in a name without a scope (that is how
   * old registry packages are written).
   */
  private static readonly PACKAGE_NAME =
    /^(?:@[a-z0-9~-][a-z0-9._~-]*\/[a-z0-9~-][a-z0-9._~-]*|[A-Za-z0-9~-][A-Za-z0-9._~-]*)$/;

  /**
   * `bannedPackages`: an array of `{ name, reason }`. No key or empty means the rule
   * bans nothing. An entry without a reason (shorter than {@link MIN_REASON_LENGTH}
   * visible characters), with an unparsed name, with an extra key, and a repeated name are
   * refused: a list that reads differently from how it is written is worse than none.
   */
  private static bannedPackages(value: unknown, fail: (detail: string) => never): void {
    if (value === undefined) {
      return;
    }
    if (!Array.isArray(value)) {
      fail('bannedPackages: expected an array of { name, reason } entries');
    }
    const seen = new Set<string>();
    (value as unknown[]).forEach((item, index) => {
      const where = `bannedPackages[${index}]`;
      const entry = LoadConfig.object(item, where, fail);
      LoadConfig.keys(entry, where, ['name', 'reason'], fail);
      const name = entry.name;
      if (typeof name !== 'string' || name.length > 214 || !LoadConfig.PACKAGE_NAME.test(name)) {
        fail(
          `${where}.name: expected a registry package name (x or @scope/x, without a version), got "${valueText(name)}"`,
        );
      }
      if (!ReasonLength.isEnough(entry.reason)) {
        fail(`${where}.reason: a ban reason is required, at least ${MIN_REASON_LENGTH} visible characters`);
      }
      if (seen.has(name as string)) {
        fail(`${where}.name: "${String(name)}" is already in the list`);
      }
      seen.add(name as string);
    });
  }

  private static validateSections(config: Record<string, unknown>, fail: (detail: string) => never): void {
    const baseline = (config.newDependencies as Record<string, unknown> | undefined)?.baseline;
    if (baseline !== undefined) {
      const body = LoadConfig.object(baseline, 'newDependencies.baseline', fail);
      const keys = Object.keys(body);
      if (keys.length !== 1 || (keys[0] !== 'gitRef' && keys[0] !== 'file')) {
        fail('newDependencies.baseline: exactly one key, gitRef or file');
      }
      LoadConfig.string(body[keys[0] as string], `newDependencies.baseline.${keys[0]}`, fail);
    }
    const installScripts = config.installScripts as Record<string, unknown> | undefined;
    if (installScripts?.othersBlockedBy !== undefined) {
      LoadConfig.string(installScripts.othersBlockedBy, 'installScripts.othersBlockedBy', fail);
    }
    const sources = config.sources as Record<string, unknown> | undefined;
    if (sources?.registries !== undefined) {
      if (!Array.isArray(sources.registries)) {
        fail('sources.registries: expected an array of URLs');
      }
      (sources.registries as unknown[]).forEach((url, index) => {
        LoadConfig.url(url, `sources.registries[${index}]`, fail);
      });
    }
    if (sources?.defaultRegistry !== undefined) {
      LoadConfig.url(sources.defaultRegistry, 'sources.defaultRegistry', fail);
    }
    const typosquatting = config.typosquatting as Record<string, unknown> | undefined;
    if (typosquatting?.popularFile !== undefined) {
      LoadConfig.string(typosquatting.popularFile, 'typosquatting.popularFile', fail);
    }
    const freshness = config.freshness as Record<string, unknown> | undefined;
    if (freshness?.minAgeDays !== undefined) {
      const days = freshness.minAgeDays;
      if (typeof days !== 'number' || !Number.isFinite(days) || days < 0) {
        fail('freshness.minAgeDays: expected a non-negative number of days');
      }
    }
    if (freshness?.metadataFile !== undefined) {
      LoadConfig.string(freshness.metadataFile, 'freshness.metadataFile', fail);
    }
    const ranges = config.floatingRanges as Record<string, unknown> | undefined;
    LoadConfig.enumArray(ranges?.forbid, 'floatingRanges.forbid', RANGE_KINDS, fail);
    LoadConfig.enumArray(ranges?.fields, 'floatingRanges.fields', DEPENDENCY_FIELDS, fail);
  }

  private static object(
    value: unknown,
    where: string,
    fail: (detail: string) => never,
  ): Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      fail(`${where}: expected an object`);
    }
    return value as Record<string, unknown>;
  }

  private static keys(
    body: Record<string, unknown>,
    where: string,
    allowed: readonly string[],
    fail: (detail: string) => never,
  ): void {
    const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
    if (unknown.length > 0) {
      fail(
        `${where}: unknown key ${unknown.map((key) => `"${key}"`).join(', ')} (allowed: ${allowed.join(', ')})`,
      );
    }
  }

  private static string(value: unknown, where: string, fail: (detail: string) => never): void {
    if (typeof value !== 'string' || value.trim() === '') {
      fail(`${where}: expected a non-empty string`);
    }
  }

  private static url(value: unknown, where: string, fail: (detail: string) => never): void {
    LoadConfig.string(value, where, fail);
    if (!URL.canParse(value as string) || !/^https?:$/.test(new URL(value as string).protocol)) {
      fail(`${where}: expected an http(s) URL, got "${String(value)}"`);
    }
  }

  private static enumArray(
    value: unknown,
    where: string,
    allowed: readonly string[],
    fail: (detail: string) => never,
  ): void {
    if (value === undefined) {
      return;
    }
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !allowed.includes(item))) {
      fail(`${where}: expected an array of ${allowed.join(', ')}`);
    }
  }
}
