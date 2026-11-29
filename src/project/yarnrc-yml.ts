import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { InputUnreadableError } from '../input-unreadable.error';
import type { YamlDocument } from '../types/yaml-document.type';
import type { YamlObject } from '../types/yaml-object.type';
import { YamlSubset } from '../yaml/yaml-subset';
import { YamlSubsetError } from '../yaml/yaml-subset.error';

/**
 * The `.yarnrc.yml` of a yarn 2+ project. yarn reads it with js-yaml and the FAILSAFE schema
 * (every scalar is a string) and converts the value to the setting type itself: a boolean is
 * `true`/`1` and `false`/`0`, anything else is a yarn error. The gate's parser is stricter
 * ({@link YamlSubset}): everything the parsers read differently is refused.
 * yarn takes a `${VARIABLE}` value from the environment: the gate does not see it.
 */
export class YarnrcYml {
  public static readonly FILE = '.yarnrc.yml';

  public static read(root: string): YamlDocument | undefined {
    const path = join(root, YarnrcYml.FILE);
    return existsSync(path) ? YarnrcYml.parse(readFileSync(path, 'utf8')) : undefined;
  }

  public static parse(text: string, label: string = YarnrcYml.FILE): YamlDocument {
    let document: YamlDocument;
    try {
      document = YamlSubset.parseFailsafe(text);
    } catch (error) {
      if (error instanceof YamlSubsetError) {
        throw new InputUnreadableError(label, error.detail, error.line);
      }
      throw error;
    }
    const value = document.value;
    if (value !== null && (typeof value !== 'object' || Array.isArray(value))) {
      throw new InputUnreadableError(label, 'expected a mapping');
    }
    return document;
  }

  public static settings(document: YamlDocument | undefined): YamlObject {
    const value = document?.value;
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : Object.create(null);
  }

  /**
   * A top-level boolean setting the way yarn converts it: `true`/`1` is
   * true, `false`/`0` is false; no key gives `undefined`; `${…}` gives `'env'`;
   * anything else (including an empty value) is refused with the line.
   */
  public static flag(document: YamlDocument | undefined, key: string): boolean | 'env' | undefined {
    const settings = YarnrcYml.settings(document);
    if (!Object.hasOwn(settings, key)) {
      return undefined;
    }
    const value = settings[key];
    if (value === true || value === 'true' || value === '1') {
      return true;
    }
    if (value === false || value === 'false' || value === '0') {
      return false;
    }
    if (typeof value === 'string' && value.includes('${')) {
      return 'env';
    }
    throw new InputUnreadableError(
      YarnrcYml.FILE,
      `${key}: expected true or false (yarn accepts true/1 and false/0)`,
      document?.lineOf(settings, key),
    );
  }
}
