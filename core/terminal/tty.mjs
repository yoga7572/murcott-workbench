// Writes to the terminal a program runs in, as another program there could (`printf … > /dev/ttys003`).
// The bytes are output: the backend's own screen takes them, and so does whoever is watching, and the
// program never reads them. It is how a screen is cleared for good, which the backend has no call for.
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isatty } from 'node:tty'

const ttyOf = pid => new Promise((yes, no) => execFile('/bin/ps', ['-o', 'tty=', '-p', String(pid)], { timeout: 10_000 }, (error, out) => {
  const name = String(out ?? '').trim()
  // `??`: it has none. Anything but a plain name is not made into a path.
  return !error && /^(ttys\d+|pts\/\d+)$/.test(name) ? yes('/dev/' + name) : no(Error('the program has no terminal'))
}))

export async function printTo(pid, bytes) {
  // Not to become this host's own terminal, and not to wait for one that was stopped (Ctrl-S).
  const file = await open(await ttyOf(pid), constants.O_WRONLY | constants.O_NOCTTY | constants.O_NONBLOCK)
  try {
    if (!isatty(file.fd)) throw Error('the program has no terminal')
    await file.write(bytes)
  } finally { await file.close() }
}
