/**
 * Package metadata from the registry, a subset of the npm registry document
 * (`GET <registry>/<name>`): `time` holds version publish dates, `versions[v].hasInstallScript`
 * tells whether there is an install script (that is how the abbreviated registry document returns it).
 */
export interface PackageMetadata {
  readonly time?: Readonly<Record<string, string>>;
  readonly versions?: Readonly<Record<string, { readonly hasInstallScript?: boolean }>>;
}
