// The one gate between a path the page sends and the disk: relative, inside the worktree, and still
// inside it after every link on the way has been followed.
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'

const missing = new Set(['ENOENT', 'ENOTDIR'])
export const isMissing = error => missing.has(error?.code)
// The page tells "not there" from other failures by these words.
export const notFound = relative => new RpcError('path_not_found', `ENOENT: no such file or directory: ${relative || '.'}`)
export const outside = () => new RpcError('path_outside_worktree', 'Access denied: path resolves outside allowed directories')

/** The path without trailing slashes; '' is the worktree itself and only allowed where asked for. */
export function relativePath(value, { root = false } = {}) {
  const text = typeof value === 'string' ? value.replace(/\/+$/, '') : ''
  if (text === '' && root && (value === '' || value === undefined)) return ''
  if (text === '' || text.includes('\0') || text.split('/').some(part => part === '' || part === '.' || part === '..')) {
    // The page shows these words as they are when a new file is given such a name.
    throw new RpcError('invalid_relative_path', 'The path has to stay inside this workspace, without empty, "." or ".." parts.')
  }
  return text
}

export const isInside = (root, target) => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep)

/** The real place of `relative`, once it is known to lie inside the worktree. */
export async function confine(root, relative) {
  let top, target
  try {
    top = await realpath(root)
    target = await realpath(path.join(top, relative))
  } catch (error) {
    if (isMissing(error)) throw notFound(relative)
    throw new RpcError('path_unavailable', `${relative || 'This workspace'} cannot be opened.`)
  }
  if (!isInside(top, target)) throw outside()
  return target
}
