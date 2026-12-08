/**
 * Constants shared by the host modules. Keeping them in one place avoids the
 * same timeout appearing with two different values in two files.
 *
 * @module dsh-update-checker/lib/constants
 */

/** Package name, also used as the service key and the profile entry name. */
export const PACKAGE = 'dsh-update-checker'

/** One automatic-check interval. */
export const DAY_MS = 24 * 60 * 60 * 1000

/** Deadline for reading the small feed document. */
export const FEED_TIMEOUT_MS = 20_000

/** Deadline for the installer transfer. */
export const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000

/** Hard ceiling for an installer, even when the feed omits its size. */
export const MAX_BYTES = 2 * 1024 * 1024 * 1024

/** How long the detached installer waiter waits for the app to quit. */
export const HANDOFF_MINUTES = 30

/** Deadline for an ordinary git command. */
export const GIT_TIMEOUT_MS = 5 * 60 * 1000

/** Deadline for `git ls-remote`. */
export const TAG_TIMEOUT_MS = 30_000

/** Deadline for a clone, fetch, checkout, or submodule update. */
export const ALPHA_TIMEOUT_MS = 20 * 60 * 1000
