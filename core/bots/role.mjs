import { constants, closeSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { RpcError } from '../rpc/host.mjs'

export function roleText(value, agent) {
  if (agent !== 'claude' || typeof value !== 'string' || value.length > 600 || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(value))
    throw new RpcError('invalid_params', 'Expected a single line for this Claude bot.')
  return value.trim()
}

const content = line => Buffer.from('# Role\n\n' + line + '\n')
const changed = () => new RpcError('role_conflict', 'The bot folder or CLAUDE.md has changed. The file was left alone.')
const same = (a, b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino && a.ctimeMs === b.ctimeMs

// A new role is opt-in. Do not adopt a file that already existed in a bot's folder,
// even if it happens to contain the same text. No project or global file is used.
export function saveRole(catalog, bot, next, rollback) {
  const folder = () => catalog.pathOf(bot.folderWorkspaceId)
  const home = folder()
  if (!home) throw changed()
  const file = join(home, 'CLAUDE.md')
  const inspect = () => lstatSync(file, { throwIfNoEntry: false })
  function replace(prior, value) {
    if (folder() !== home) throw changed()
    const previous = inspect()
    if (prior === undefined) {
      if (previous) throw changed()
    } else {
      const expected = content(prior)
      if (!previous?.isFile() || previous.nlink !== 1 || previous.size !== expected.length) throw changed()
      const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        if (!same(previous, fstatSync(fd)) || !readFileSync(fd).equals(expected)) throw changed()
      } finally { closeSync(fd) }
    }
    if (value === undefined) {
      if (!same(previous, inspect())) throw changed()
      unlinkSync(file)
      return
    }
    const stage = join(home, '.murcott-role-' + randomUUID())
    const fd = openSync(stage, 'wx', 0o600)
    try {
      writeFileSync(fd, content(value))
      fsyncSync(fd)
      if (folder() !== home || !same(fstatSync(fd), lstatSync(stage))) throw changed()
      if (previous) {
        if (!same(previous, inspect())) throw changed()
        renameSync(stage, file)
      } else {
        linkSync(stage, file)
      }
    } finally {
      try {
        if (folder() === home && same(fstatSync(fd), lstatSync(stage, { throwIfNoEntry: false }))) unlinkSync(stage)
      } finally { closeSync(fd) }
    }
  }
  replace(bot.roleSummary, next)
  rollback(() => replace(next, bot.roleSummary))
}
