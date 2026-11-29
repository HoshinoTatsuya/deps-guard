import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { LoadConfig } from './config/load-config';

const ROOT = join(__dirname, '..');
const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

/** README ```ts blocks: the first line is `// examples/<file>.ts`, the rest is a verbatim piece of that file. */
const blocks = (readme: string): Array<{ readonly label: string; readonly body: string }> =>
  [...read(readme).matchAll(/```ts\n([\s\S]*?)```/g)].map((match) => {
    const [label = '', ...rest] = (match[1] ?? '').split('\n');
    return { label, body: rest.join('\n').trim() };
  });

/**
 * README code is files from examples/: TypeScript is checked by typecheck against
 * the real API, the `deps-guard.json` configuration by the package configuration parser.
 * A block that is not in the examples could drift from the API unnoticed.
 */
describe.each(['README.md', 'README.ru.md'])('%s quotes examples/', (readme) => {
  const found = blocks(readme);

  it('there are at least as many TypeScript blocks as example files (the sample did not degenerate)', () => {
    const files = readdirSync(join(ROOT, 'examples')).filter((file) => file.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(2);
    expect(found.length).toBeGreaterThanOrEqual(files.length);
  });

  it('every TypeScript block is named by an example file and is present in it verbatim', () => {
    const problems = found.flatMap(({ label, body }) => {
      const file = /^\/\/ (examples\/[a-z.-]+\.ts)$/.exec(label)?.[1];
      if (file === undefined || !existsSync(join(ROOT, file))) {
        return [`block without an example file: ${label}`];
      }
      return body !== '' && read(file).includes(body)
        ? []
        : [`${file}: the block text differs from the file`];
    });
    expect(problems).toEqual([]);
  });

  it('the configuration from the README is verbatim examples/deps-guard.json', () => {
    expect(read(readme)).toContain(read('examples/deps-guard.json').trim());
  });
});

describe('examples/deps-guard.json', () => {
  it('the configuration passes the package parser entirely, without dropped keys', () => {
    const config = JSON.parse(read('examples/deps-guard.json')) as unknown;
    expect(LoadConfig.validate(config)).toEqual(config);
  });
});
