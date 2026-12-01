/**
 * `server-only` throws at import time unless the importer is in a React Server
 * Component graph, which no vitest project is. The package exists to stop a
 * server module being pulled into a client bundle; under test there is no
 * client bundle, so a no-op is the correct stand-in.
 *
 * Aliased in `vitest.config.mts`. Without it, every suite that touches
 * `src/lib/pheweb/**` fails at import with "This module cannot be imported from
 * a Client Component module".
 */
export {};
