import type { DEPENDENCY_FIELDS } from '../constants/dependency-fields.constant';

/** A package.json field with installed dependencies. */
export type DependencyField = (typeof DEPENDENCY_FIELDS)[number];
