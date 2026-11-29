import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { InputUnreadableError } from '../input-unreadable.error';
import type { Lockfile } from '../types/lockfile.type';
import { ParseNpmLock } from './parse-npm-lock';
import { ParsePnpmLock } from './parse-pnpm-lock';
import { ParseYarnBerryLock } from './parse-yarn-berry-lock';
import { ParseYarnLock } from './parse-yarn-lock';

/**
 * Find and parse the project lockfile. Without an explicit path, exactly one of the
 * known ones: two (pnpm and npm side by side) are refused, because it is unknown which one
 * CI installs with, and checking the wrong file is a green tick for something unchecked.
 */
export class ReadLockfile {
  public static readonly KNOWN = [
    'pnpm-lock.yaml',
    'package-lock.json',
    'npm-shrinkwrap.json',
    'yarn.lock',
  ] as const;

  public static read(root: string, configured?: string): Lockfile {
    const path = configured ?? ReadLockfile.detect(root);
    let text: string;
    try {
      text = readFileSync(join(root, path), 'utf8');
    } catch (error) {
      throw new InputUnreadableError(path, `lockfile not read (${(error as Error).message})`);
    }
    return ReadLockfile.parse(path, text);
  }

  /** Parse the lockfile text by the file name (`.yaml` is pnpm, `.json` is npm, `.lock` is yarn). */
  public static parse(path: string, text: string): Lockfile {
    const name = basename(path);
    if (name.endsWith('.yaml') || name.endsWith('.yml')) {
      return ParsePnpmLock.parse(text, path);
    }
    if (name.endsWith('.json')) {
      return ParseNpmLock.parse(text, path);
    }
    if (name.endsWith('.lock')) {
      // As yarn 2+ itself decides: the "# yarn lockfile v1" header at the start (after comments) means yarn 1, otherwise berry YAML.
      return /^(?:#.*\r?\n)*?#\s+yarn\s+lockfile\s+v1\r?\n/i.test(text.replace(/^\uFEFF/, ''))
        ? ParseYarnLock.parse(text, path)
        : ParseYarnBerryLock.parse(text, path);
    }
    throw new InputUnreadableError(path, 'lockfile format not recognised by the name (.yaml, .json, .lock)');
  }

  private static detect(root: string): string {
    const found = ReadLockfile.KNOWN.filter((name) => existsSync(join(root, name)));
    if (found.length !== 1) {
      throw new InputUnreadableError(
        '.',
        found.length === 0
          ? `no lockfile (${ReadLockfile.KNOWN.join(', ')}): the dependency tree cannot be checked without it`
          : `several lockfiles (${found.join(', ')}): set the one to check with the lockfile key`,
      );
    }
    return found[0] as string;
  }
}
