/**
 * Test bootstrap: routes the three desktop packages to local stubs so the host
 * entry can be imported by Node without the Electron/DSH runtime.
 */

import { register } from 'node:module'

register('./hooks.mjs', import.meta.url)
