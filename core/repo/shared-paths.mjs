// Paths a project shares with the workspaces made from it (node_modules and the like). On the Mac's own
// file system a copy costs no space and is independent; elsewhere the workspace gets a link. Which links
// were made is remembered, because before a workspace is deleted exactly those are taken away again.
import { execFile } from 'node:child_process'
import { lstat, mkdir, readlink, rm, stat, statfs, symlink, unlink } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { WRITE_TIMEOUT } from './git.mjs'
import { confine, isInside, relativePath } from './paths.mjs'

const run = promisify(execFile)
const there = file => lstat(file).catch(() => null)

// The system volume of a Mac is always of the kind that can clone. `cp -c` would quietly copy every
// byte on any other, so the two places are compared first.
async function canClone(from, to) {
  if (process.platform !== 'darwin') return false
  const [a, b, own, system] = await Promise.all([stat(from), stat(to), statfs(from), statfs('/')])
  return a.dev === b.dev && own.type === system.type
}
async function clone(from, to, folder) {
  if (!folder) return run('/bin/cp', ['-n', '-c', '-p', from, to], { timeout: WRITE_TIMEOUT })
  // Made here and nowhere else, so what a failed copy leaves in it may be cleared away.
  await mkdir(to)
  try { await run('/bin/cp', ['-n', '-c', '-R', '-p', from + '/.', to], { timeout: WRITE_TIMEOUT }) }
  catch (error) { await rm(to, { recursive: true, force: true }); throw error }
}
/** The nearest part of `dir` that exists must lie in `root`: a link among a branch's own files could lead out. */
async function makeParents(root, dir) {
  const missing = []
  let at = dir
  for (; !await there(path.join(root, at)); at = path.dirname(at)) missing.unshift(path.basename(at))
  const real = await confine(root, at === '.' ? '' : at)
  await mkdir(path.join(real, ...missing), { recursive: true })
}

/** → { links: [{ path, to }], problems: [sentence] }. What the branch brought itself is left as it is. */
export async function shareInto(project, workspace, wanted = [], { cloning = canClone } = {}) {
  const links = [], problems = []
  for (const name of new Set(wanted)) {
    try {
      const file = relativePath(name.replace(/^(\.\/)+/, ''))
      if (file.split('/').some(part => part.toLowerCase() === '.git')) throw Error('it belongs to git')
      const from = path.join(project, file), to = path.join(workspace, file)
      const source = await stat(from).catch(() => null)
      if (!source) { problems.push(`${file} was not shared: the project folder has none.`); continue }
      if (await there(to)) continue
      await makeParents(workspace, path.dirname(file))
      // A link in the project is linked too, so that both lead to the same place.
      if (!(await lstat(from)).isSymbolicLink() && await cloning(from, workspace)) {
        try { await clone(from, to, source.isDirectory()); continue } catch { if (await there(to)) throw Error('copying it stopped halfway') }
      }
      await symlink(from, to)
      links.push({ path: file, to: from })
    } catch (error) { problems.push(`${name} was not shared: ${error.message}`) }
  }
  return { links, problems }
}

/** The links made here that are still the same. */
export async function ownLinks(workspace, links = []) {
  const own = []
  for (const link of links) {
    const at = path.join(workspace, link.path)
    if (await readlink(at).catch(() => null) === link.to && isInside(workspace, at)) own.push(link)
  }
  return own
}

/** Takes away the links made here that are still the same. → a function that puts them back. */
export async function unshare(workspace, links = []) {
  const gone = []
  for (const { path: file, to } of await ownLinks(workspace, links)) {
    const at = path.join(workspace, file)
    await unlink(at)
    gone.push([to, at])
  }
  return async () => { for (const [to, at] of gone) await symlink(to, at).catch(() => {}) }
}
