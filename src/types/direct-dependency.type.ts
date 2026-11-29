import type { DependencyField } from './dependency-field.type';

/** A direct dependency from package.json. */
export interface DirectDependency {
  readonly field: DependencyField;
  /** The key in package.json (for an `npm:` alias, the alias name the package lives under in node_modules). */
  readonly name: string;
  /** The real package name in the registry: for an `npm:` alias, the target name. */
  readonly target: string;
  readonly specifier: string;
  readonly line?: number;
}
