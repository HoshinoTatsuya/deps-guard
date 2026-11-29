/** An install registry from the project `.npmrc`/`.yarnrc`. */
export interface RegistryDeclaration {
  /** `registry` or `@scope:registry`. */
  readonly key: string;
  /** `@scope` for a scope registry; `undefined` means the default registry. */
  readonly scope: string | undefined;
  readonly value: string;
  readonly path: string;
  readonly line: number;
}
