/**
 * The base for "new" dependencies: a git revision (`origin/main`, the MR merge-base)
 * or a recorded baseline file (`deps-guard baseline`).
 */
export type BaselineSource = { readonly gitRef: string } | { readonly file: string };
