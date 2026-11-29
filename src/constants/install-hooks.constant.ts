import { deepFreeze } from '../deep-freeze';

/**
 * Lifecycle scripts the manager runs when installing a package
 * as a dependency. A package with `binding.gyp` and without its own `install` is built by npm and pnpm
 * with `node-gyp rebuild`: that is an install script too.
 */
export const INSTALL_HOOKS = ['preinstall', 'install', 'postinstall'] as const;

deepFreeze(INSTALL_HOOKS);
