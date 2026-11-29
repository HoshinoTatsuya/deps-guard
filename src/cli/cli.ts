import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { BaselineFile } from '../baseline/baseline-file';
import { RunCheck } from '../check/run-check';
import { LoadConfig } from '../config/load-config';
import { EXIT_CODE } from '../constants/exit-code.constant';
import { InputUnreadableError } from '../input-unreadable.error';
import { ReadLockfile } from '../lockfile/read-lockfile';
import { FetchMetadata } from '../metadata/fetch-metadata';
import { CatalogSettings } from '../project/catalog-settings';
import { ConfigDependencies } from '../project/config-dependencies';
import { PnpmWorkspace } from '../project/pnpm-workspace';
import { ReadManifests } from '../project/read-manifests';
import { ReadRegistrySettings } from '../project/read-registry-settings';
import { YarnToolchain } from '../project/yarn-toolchain';
import { YarnrcYml } from '../project/yarnrc-yml';
import { ExitCodeOf } from '../report/exit-code-of';
import { RenderReport } from '../report/render-report';
import type { CliIo } from '../types/cli-io.type';
import type { DepsGuardConfig } from '../types/deps-guard-config.type';
import type { ReportFormat } from '../types/report-format.type';
import { valueText } from '../value-text';

/**
 * `deps-guard check | baseline | metadata`. Exit codes are {@link EXIT_CODE}:
 * 0 clean, 1 violations, 2 not verified, an input not read or an invalid invocation.
 */
export class Cli {
  public static readonly USAGE = [
    'usage:',
    '  deps-guard check [--root DIR] [--base REF] [--format text|json|sarif|junit] [--out FILE] [--now ISO]',
    '  deps-guard baseline [--root DIR] [--out FILE]',
    '  deps-guard metadata [--root DIR] [--registry URL] [--out FILE] [--timeout-ms N]',
    '    (the Authorization header for a private registry is the DEPS_GUARD_REGISTRY_AUTH variable)',
  ].join('\n');

  private static readonly FORMATS: readonly ReportFormat[] = ['text', 'json', 'sarif', 'junit'];

  public static async main(argv: readonly string[], io: CliIo): Promise<number> {
    const [command, ...rest] = argv;
    try {
      switch (command) {
        case 'check':
          return Cli.check(rest, io);
        case 'baseline':
          return Cli.baseline(rest, io);
        case 'metadata':
          return await Cli.metadata(rest, io);
        default:
          io.stderr(
            `${command === undefined ? 'no command given' : `unknown command "${command}"`}\n${Cli.USAGE}\n`,
          );
          return EXIT_CODE.unverified;
      }
    } catch (error) {
      io.stderr(`deps-guard: ${error instanceof Error ? error.message : valueText(error)}\n`);
      return EXIT_CODE.unverified;
    }
  }

  private static check(argv: readonly string[], io: CliIo): number {
    const { values } = parseArgs({
      args: [...argv],
      options: {
        root: { type: 'string' },
        base: { type: 'string' },
        format: { type: 'string', default: 'text' },
        out: { type: 'string' },
        now: { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    });
    const format = values.format as ReportFormat;
    if (!Cli.FORMATS.includes(format)) {
      throw new Error(`format "${values.format}" is not supported (${Cli.FORMATS.join(', ')})`);
    }
    if (values.now !== undefined) {
      Cli.checkNow(values.now, io.clock?.() ?? new Date());
    }
    const report = RunCheck.run({
      root: resolve(io.cwd, values.root ?? '.'),
      ...(values.base === undefined ? {} : { baseRef: values.base }),
      ...(values.now === undefined ? {} : { now: new Date(values.now) }),
      env: io.env,
    });
    if (values.out !== undefined) {
      writeFileSync(resolve(io.cwd, values.out), RenderReport.render(format, report));
      io.stdout(RenderReport.render('text', report));
    } else {
      io.stdout(RenderReport.render(format, report));
    }
    return ExitCodeOf.report(report);
  }

  private static baseline(argv: readonly string[], io: CliIo): number {
    const { values } = parseArgs({
      args: [...argv],
      options: { root: { type: 'string' }, out: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    });
    const root = resolve(io.cwd, values.root ?? '.');
    const config = Cli.optionalConfig(root);
    const baseline = config?.newDependencies?.baseline;
    const out = values.out ?? (baseline && 'file' in baseline ? baseline.file : 'deps-guard.baseline.json');
    const lock = ReadLockfile.read(root, config?.lockfile);
    const workspace = lock.kind === 'pnpm' ? PnpmWorkspace.read(root) : undefined;
    BaselineFile.write(
      root,
      out,
      ReadManifests.read(root, lock, PnpmWorkspace.settings(workspace)),
      [
        ...ConfigDependencies.of(workspace).map((entry) => entry.name),
        ...(lock.kind === 'yarn-berry' ? YarnToolchain.onDisk(root).map((entry) => entry.name) : []),
      ],
      CatalogSettings.of(lock.kind, workspace, lock.kind === 'yarn-berry' ? YarnrcYml.read(root) : undefined)
        .settings,
    );
    io.stdout(`baseline written: ${out}\n`);
    return EXIT_CODE.clean;
  }

  private static async metadata(argv: readonly string[], io: CliIo): Promise<number> {
    const { values } = parseArgs({
      args: [...argv],
      options: {
        root: { type: 'string' },
        registry: { type: 'string' },
        out: { type: 'string' },
        'timeout-ms': { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    });
    const root = resolve(io.cwd, values.root ?? '.');
    const config = Cli.optionalConfig(root);
    const lockKind = ReadLockfile.read(root, config?.lockfile).kind;
    const declared = ReadRegistrySettings.read(root, lockKind);
    // Packages are installed from the registry of the project's .npmrc if it is set; scope registries come from there too.
    const registry =
      values.registry ??
      declared.filter((entry) => entry.scope === undefined).at(-1)?.value ??
      config?.sources?.defaultRegistry;
    if (registry === undefined) {
      throw new Error(
        'no registry set: --registry, registry in the project .npmrc or sources.defaultRegistry',
      );
    }
    const scopeRegistries = Object.fromEntries(
      declared.flatMap((entry) => (entry.scope === undefined ? [] : [[entry.scope, entry.value] as const])),
    );
    const timeoutMs = values['timeout-ms'] === undefined ? undefined : Number(values['timeout-ms']);
    if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs <= 0)) {
      throw new Error(`--timeout-ms: expected a positive integer, got "${values['timeout-ms']}"`);
    }
    const out = values.out ?? config?.freshness?.metadataFile ?? 'deps-guard.metadata.json';
    const lock = ReadLockfile.read(root, config?.lockfile);
    const authorization = io.env.DEPS_GUARD_REGISTRY_AUTH;
    const { metadata, errors } = await FetchMetadata.run({
      registry,
      scopeRegistries,
      packages: lock.packages,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(authorization === undefined || authorization === '' ? {} : { authorization }),
    });
    // A relative one is from the root (check reads the cache), an absolute one as is.
    const path = resolve(root, out);
    const previous = existsSync(path)
      ? (JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>)
      : {};
    const merged = { ...previous, ...metadata };
    const sorted = Object.fromEntries(
      Object.keys(merged)
        .sort()
        .map((name) => [name, merged[name]]),
    );
    writeFileSync(path, `${JSON.stringify(sorted, null, 2)}\n`);
    io.stdout(`metadata: ${Object.keys(metadata).length} packages written to ${out}\n`);
    if (errors.length > 0) {
      io.stderr(`not fetched ${errors.length}:\n${errors.map((line) => `  ${line}`).join('\n')}\n`);
      return EXIT_CODE.unverified;
    }
    return EXIT_CODE.clean;
  }

  /**
   * `--now` is an ISO 8601 date (`2026-11-16` or `2026-11-16T10:00:00Z`, with a zone):
   * the lax `Date.parse` would read `1` as the year 2001. A reference time later than
   * the present by more than a day is refused: it would silently turn freshness off.
   */
  private static checkNow(value: string, clock: Date): void {
    const iso = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
    const parsed = Date.parse(value);
    // Date.parse silently moves `2026-02-30` to March: the day must stay the same.
    const sameDay =
      !Number.isNaN(parsed) &&
      new Date(Date.parse(value.slice(0, 10))).toISOString().startsWith(value.slice(0, 10));
    if (!iso.test(value) || !sameDay) {
      throw new Error(`--now: "${value}" is not an ISO 8601 date (2026-11-16 or 2026-11-16T10:00:00Z)`);
    }
    if (parsed > clock.getTime() + 24 * 60 * 60 * 1000) {
      throw new Error(
        `--now: "${value}" is in the future: a reference time later than the present would turn the freshness check off`,
      );
    }
  }

  private static optionalConfig(root: string): DepsGuardConfig | undefined {
    if (!existsSync(join(root, LoadConfig.FILE))) {
      return undefined;
    }
    try {
      return LoadConfig.fromRoot(root);
    } catch (error) {
      if (error instanceof InputUnreadableError) {
        throw new Error(error.message);
      }
      throw error;
    }
  }
}
