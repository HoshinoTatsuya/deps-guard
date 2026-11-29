import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

/**
 * A throwaway spec directory. Only a directory from `mkdtemp` with the spec prefix
 * inside the system tmp is removed: a mistake in the path will not send `rm -r` anywhere else.
 */
export class TempDir {
  public static readonly PREFIX = 'deps-guard-spec-';

  public static readonly FIXTURES = join(__dirname, '..', '..', 'fixtures');

  public static create(files: Readonly<Record<string, string>> = {}): string {
    const dir = mkdtempSync(join(realpathSync(tmpdir()), TempDir.PREFIX));
    TempDir.write(dir, files);
    return dir;
  }

  public static write(dir: string, files: Readonly<Record<string, string>>): void {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  }

  /** Copy the `fixtures/<name>` fixture into the directory (on top). */
  public static copyFixture(name: string, dir: string): void {
    cpSync(join(TempDir.FIXTURES, name), dir, { recursive: true });
  }

  public static remove(dir: string): void {
    const root = realpathSync(tmpdir());
    if (dirname(dir) !== root || !basename(dir).startsWith(TempDir.PREFIX)) {
      throw new Error(`refusing to remove ${dir}: not a spec directory`);
    }
    rmSync(dir, { recursive: true, force: true });
  }
}
