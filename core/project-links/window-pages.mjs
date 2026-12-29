// The desktop window's private channel. No registered RPC accepts a path or grants a project
// access to a directory. An ordinary file open never consumes the choice kept here.
import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { anchor, read } from './files.mjs'

const unavailable = { status: 'unavailable' }
const channel = 'project-pages'
const names = new Map([
  ['goals', ['PRODUCT.md','目標.md','目标.md','GOALS.md']],
  ['criteria', ['prd/規格表.md','prd/规格表.md','驗收條件.md','验收条件.md','ACCEPTANCE.md']],
  ['progress', ['進度.md','进度.md','PROGRESS.md','releases/0.1-進度板.md','releases/0.1-进度板.md']],
  ['index', ['README.md']]
])
const stat = file => lstatSync(file, { bigint: true })
const identity = s => [s.dev, s.ino, s.birthtimeNs].join(':')
const local = path => typeof path === 'string' && isAbsolute(path) && !path.startsWith('//') &&
  !path.startsWith('\\\\') && resolve(path) === path

function rootOf(repo) {
  if (!repo || repo.connectionId || !local(repo.path)) return null
  const tree = anchor(repo.path), path = join(tree.path, '.meta'), entry = stat(path)
  if (!entry.isSymbolicLink() && !entry.isDirectory()) return null
  return { tree, path, link: identity(entry), symbolic: entry.isSymbolicLink() }
}

// Never dereference an unchosen target. The first link must name the exact picked directory.
// anchor rejects a symlink in the picked path and read rejects one in any nested part.
function paired(root, picked) {
  if (!local(picked)) return null
  const raw = root.symbolic ? readlinkSync(root.path) : '.meta'
  if (raw.startsWith('//') || raw.startsWith('\\\\') || resolve(root.tree.path, raw) !== picked) return null
  const folder = anchor(picked)
  if (realpathSync(root.path) !== picked || identity(stat(root.path)) !== root.link) return null
  return { folder, record: { project:root.tree.id, link:root.link, path:picked, folder:identity(stat(picked)) } }
}

function list(folder) {
  const pages = []
  for (const [id, choices] of names) {
    for (const file of choices) {
      try {
        const [sub, name] = file.split('/')
        if (name) anchor(join(folder.path, sub))
        const entry = stat(join(folder.path, file))
        if (!entry.isFile() || entry.nlink !== 1n) continue
        pages.push({ id, file })
        break
      } catch { /* Missing or linked pages are not offered. */ }
    }
  }
  return pages
}

export function projectPages({ project, settings }) {
  const saved = settings.projectPages
  return (id, action, value) => {
    try {
      const repo = project(id)
      if (!repo || repo.connectionId) return unavailable
      if (action === 'forget') saved.forget(id)
      const known = saved.get(id)
      let root
      try { root = rootOf(repo) } catch {}
      if (!root) return known ? {status:'changed'} : unavailable
      const name = repo.displayName
      if (action === 'choose') {
        let selection
        try { selection = paired(root, value) } catch {}
        if (!selection) return { status:'mismatch', name }
        saved.remember(id, selection.record)
      } else if (!known) return { status:'unpaired', name }
      const current = action === 'choose' ? saved.get(id) : known
      const check = () => {
        try {
          const match = paired(rootOf(project(id)), current.path)
          if (match && match.record.project === current.project && match.record.link === current.link &&
              match.record.folder === current.folder) return match.folder
        } catch {}
        return null
      }
      const folder = check()
      if (!folder) return { status:'changed', name }
      const pages = list(folder)
      let text
      if (action === 'read') {
        const item = pages.find(p => p.id === value)
        if (!item) return { status:'missing', name, pages }
        try { text = read(folder,item.file).text } catch { return { status:'missing', name, pages } }
      }
      if (!check()) return { status:'changed', name }
      return { status:'ready', name, pages, ...(text === undefined ? {} : { text }) }
    } catch { return unavailable }
  }
}

// Only the host's parent process owns this connection. It is not a socket or a web endpoint.
export function serveProjectPages(parent, run) {
  parent.on('message', message => {
    if (message?.channel !== channel) return
    const { request, project, action, value } = message
    parent.send({ channel, request, answer: run(project, action, value) }, () => {})
  })
}

export function windowPages(child, choose) {
  let sequence = 0
  const requests = new Map()
  child.on('message', message => {
    if (message?.channel === channel) requests.get(message.request)?.(message.answer)
  })
  child.once('exit', () => { for (const finish of requests.values()) finish(unavailable) })
  const call = (project, action, value) => new Promise(resolve => {
    const request = ++sequence
    const finish = answer => { clearTimeout(timer); requests.delete(request); resolve(answer) }
    const timer = setTimeout(() => finish(unavailable), 6000)
    requests.set(request,finish)
    child.send({ channel,request,project,action,value }, error => { if (error) finish(unavailable) })
  })
  return async args => {
    const { environmentId, project, action, page } = args ?? {}
    if (environmentId !== 'murcott-local' || typeof project !== 'string' || !project || project.length > 256 ||
        !['state','choose','read','forget'].includes(action) ||
        Object.keys(args).some(k => !['project','action','environmentId','page'].includes(k)) ||
        (action === 'read' ? !names.has(page) : page !== undefined)) return unavailable
    if (action !== 'choose') return call(project, action, page)
    const before = await call(project,'state')
    if (!before.name) return before
    const picked = await choose(before.name)
    return picked ? call(project,'choose',picked) : call(project,'state')
  }
}
