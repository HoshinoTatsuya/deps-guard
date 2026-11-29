import { deepFreeze } from '../deep-freeze';
import { INSTALL_HOOKS } from './install-hooks.constant';

/**
 * Scripts the manager runs for a dependency from git or a local
 * directory: `prepare` is added to the install scripts (the package is built from
 * source on install). For a registry package `prepare` is not run.
 */
export const SOURCE_BUILD_HOOKS = [...INSTALL_HOOKS, 'prepare'] as const;

deepFreeze(SOURCE_BUILD_HOOKS);
