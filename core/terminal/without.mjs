// The terminal backend can add names to the environment it starts a program with, or change them, but not
// take one out. A program that must not see one is started through `env -u`, which becomes that program:
// the same process, with the arguments it was given.
import { accessSync, constants } from 'node:fs'
import { resolve } from 'node:path'

// The backend's own folders are in its environment. In a terminal they would hide the person's settings
// from git, gh and the like, and an empty value is not the same as none: some programs take it for a path.
const OWN = ['XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR']
const ENV = '/usr/bin/env'
// `env` would take a path with a `=` in it for one more variable.
const EXEC = ['/bin/sh', '-c', 'exec "$0" "$@"']

// Of these names, what a terminal gets so that it has just what the person's own terminals have.
export const personsOwn = env => ({
  base: Object.fromEntries(OWN.filter(name => env[name] !== undefined).map(name => [name, env[name]])),
  unset: OWN.filter(name => env[name] === undefined)
})

export function without(names, argv, cwd = '/') {
  if (!names.length) return argv
  // Said here, or `env` would start and say it in a terminal that is over at once.
  accessSync(resolve(cwd, argv[0]), constants.X_OK)
  return [ENV, ...names.flatMap(name => ['-u', name]), ...(argv[0].includes('=') ? EXEC : []), ...argv]
}

// The command as it was asked for, of one that may have gone through `without`.
export function asked(argv) {
  if (!Array.isArray(argv) || argv[0] !== ENV) return argv
  let at = 1
  while (argv[at] === '-u' && OWN.includes(argv[at + 1])) at += 2
  if (at === 1 || at >= argv.length) return argv
  return argv.slice(EXEC.every((word, i) => argv[at + i] === word) && argv[at + EXEC.length]?.includes('=') ? at + EXEC.length : at)
}
