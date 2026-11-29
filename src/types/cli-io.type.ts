/** CLI input and output (replaced in tests). */
export interface CliIo {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  stdout(text: string): void;
  stderr(text: string): void;
  /** The present time (the process clock by default); for the `--now` check. */
  clock?(): Date;
}
