/** `node --import murcott-test-register.mjs`: installs the plugin test hooks shipped beside it. */
import { register } from 'node:module'

register('./murcott-test-hooks.mjs', import.meta.url)
