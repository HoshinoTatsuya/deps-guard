import { deepFreeze } from '../deep-freeze';

/**
 * package.json fields whose dependencies are installed into the project tree.
 * `peerDependencies` is not included: a compatibility declaration is installed by the
 * consumer, not by the project.
 */
export const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;

deepFreeze(DEPENDENCY_FIELDS);
