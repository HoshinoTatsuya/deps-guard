import { BaselineFile } from './baseline/baseline-file';
import { RunCheck } from './check/run-check';
import { ReadLockfile } from './lockfile/read-lockfile';
import { FetchMetadata } from './metadata/fetch-metadata';
import { CatalogSettings } from './project/catalog-settings';
import { ConfigDependencies } from './project/config-dependencies';
import { PnpmWorkspace } from './project/pnpm-workspace';
import { ReadManifests } from './project/read-manifests';
import { YarnToolchain } from './project/yarn-toolchain';
import { YarnrcYml } from './project/yarnrc-yml';
import { ExitCodeOf } from './report/exit-code-of';
import { RenderReport } from './report/render-report';
import type { CheckOptions } from './types/check-options.type';
import type { CheckReport } from './types/check-report.type';
import type { FetchMetadataOptions } from './types/fetch-metadata-options.type';
import type { Lockfile } from './types/lockfile.type';
import type { PackageMetadata } from './types/package-metadata.type';
import type { ReportFormat } from './types/report-format.type';

/** The programmatic interface of the gate: the same as the CLI does. */
export class DepsGuard {
  /** Check the project with all rules. Does not throw on an unread input: that is the `broken` verdict. */
  public static check(options: CheckOptions): CheckReport {
    return RunCheck.run(options);
  }

  /** The exit code by the report: 0 clean, 1 violations, 2 not verified. */
  public static exitCode(report: CheckReport): number {
    return ExitCodeOf.report(report);
  }

  public static render(format: ReportFormat, report: CheckReport): string {
    return RenderReport.render(format, report);
  }

  /** The parsed lockfile of the project (throws InputUnreadableError). */
  public static readLockfile(root: string, path?: string): Lockfile {
    return ReadLockfile.read(root, path);
  }

  /** The baseline file text for the project's current package.json files. */
  public static renderBaseline(root: string, lockfilePath?: string): string {
    const lock = ReadLockfile.read(root, lockfilePath);
    const workspace = lock.kind === 'pnpm' ? PnpmWorkspace.read(root) : undefined;
    return BaselineFile.render(
      ReadManifests.read(root, lock, PnpmWorkspace.settings(workspace)),
      [
        ...ConfigDependencies.of(workspace).map((config) => config.name),
        ...(lock.kind === 'yarn-berry' ? YarnToolchain.onDisk(root).map((entry) => entry.name) : []),
      ],
      CatalogSettings.of(lock.kind, workspace, lock.kind === 'yarn-berry' ? YarnrcYml.read(root) : undefined)
        .settings,
    );
  }

  /** Registry metadata for the lockfile packages (publish dates, the script flag). */
  public static fetchMetadata(
    options: FetchMetadataOptions,
  ): Promise<{ metadata: Record<string, PackageMetadata>; errors: string[] }> {
    return FetchMetadata.run(options);
  }
}
