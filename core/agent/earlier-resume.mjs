// Adapted from Alma (MIT). Copyright (c) 2025-2026 yetone. License: core/agent/LICENSE-alma
import { constants as C } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { worktreeId } from '../pane/tabs.mjs'
import { sessionId } from './earlier.mjs'

const refuse = () => new RpcError('agent_session_resume_not_authorized', 'This conversation is not available in this workspace.')
const uncertain = () => new RpcError('agent_session_ownership_unknown', 'Cannot verify whether another terminal owns this conversation.')

// A shorter rewrite can leave bytes after the first complete object.
function firstObject(s) {
  let start = s.indexOf('{'), depth = 0, quote = false
  if (start < 0 || s.slice(0, start).trim()) return null
  for (let i = start; i < s.length; i++) {
    const c = s[i]
    if (quote) { if (c === '\\') i++; else if (c === '"') quote = false }
    else if (c === '"') quote = true
    else if (c === '{' || c === '[') depth++
    else if ((c === '}' || c === ']') && --depth === 0) {
      try { return JSON.parse(s.slice(start, i + 1)) } catch { return null }
    }
  }
  return null
}
async function registration(dir, name) {
  const file = join(dir, name)
  if (await realpath(file) !== file) throw uncertain()
  const fd = await open(file, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK)
  try {
    const st = await fd.stat()
    if (!st.isFile() || st.size > 64 * 1024 || await realpath(file) !== file) throw uncertain()
    const bytes = Buffer.alloc(st.size), { bytesRead } = await fd.read(bytes, 0, bytes.length, 0)
    const now = await lstat(file)
    if (now.ino !== st.ino || now.dev !== st.dev || now.size !== st.size || now.ctimeMs !== st.ctimeMs || bytesRead !== st.size) throw uncertain()
    return firstObject(bytes.toString('utf8'))
  } finally { await fd.close() }
}
async function unclaimed(config, id, processes) {
  const dir = join(await realpath(config), 'sessions')
  let names
  try {
    if (await realpath(dir) !== dir) throw uncertain()
    names = (await readdir(dir)).filter(s => /^[1-9]\d*\.json$/.test(s))
  } catch (e) { if (e.code === 'ENOENT') return; throw uncertain() }
  if (!names.length) return
  const all = await processes()
  if (!Array.isArray(all)) throw uncertain()
  const byPid = new Map(all.map(p => [p.pid, p]))
  for (const name of names) {
    const pid = Number(name.slice(0,-5)), proc = byPid.get(pid)
    if (!proc) continue
    const comm = basename(proc.name), native = /^(claude|claude-code)$/.test(comm) ||
      /\/claude\/versions\/\d[^/]*$/.test(proc.name)
    // A reused pid with an unrelated image is not a live Claude. A generic interpreter
    // can be Claude but comm alone cannot prove it; never turn that uncertainty into a launch.
    if (!native && !/^(node|bun|deno)(\.exe)?$/.test(comm)) continue
    let row
    try { row = await registration(dir, name) } catch (e) { if (e.code === 'ENOENT') continue; throw uncertain() }
    if (typeof row?.sessionId !== 'string') throw uncertain()
    if (row.sessionId.toLowerCase() !== id) continue
    if (!native || typeof row.cwd !== 'string') throw uncertain()
    throw new RpcError('agent_session_conflict', 'This conversation is open in another terminal (pid ' + pid + ', folder ' + row.cwd + ').')
  }
}

export function openEarlierResume({ history, tabs, agents, processes }) {
  const pending = new Map(), starting = new Set()
  // Also used for ordinary Reopen Closed Tab and after a host restart. Perform the
  // check after CLI lookup and return a short-lived reservation right at terminal creation.
  agents.verifyEarlier(async (key, cwd, resume) => {
    const id = resume.id.toLowerCase(), place = history.place(key)
    if (!place || resume.config !== history.config) throw refuse()
    const row = await history.match(key, id)
    if (!row || await realpath(cwd).catch(() => null) !== row.cwd) throw refuse()
    await unclaimed(history.config, id, processes)
    if (history.place(key)?.root !== place.root) throw refuse()
    if (starting.has(id) || agents.heldSessions().has(id))
      throw new RpcError('agent_session_conflict', 'This conversation already has a terminal.')
    starting.add(id)
    return { env: history.env, check() { if (history.place(key)?.root !== place.root) throw refuse() }, release() { starting.delete(id) } }
  })
  function existing(key, id) {
    const seat = agents.heldSessions().get(id)
    if (!seat) return null
    const tab = tabs.list({ worktree: key }).tabs.find(t => t.parentTabId === seat && t.launchAgent === 'claude')
    if (!tab) throw refuse()
    const { terminal } = tabs.resolvePane({ worktreeId: key, paneKey: seat + ':' + tab.leafId })
    if (!terminal) throw uncertain()
    return { disposition: 'adopted', terminal }
  }
  async function ensure(p = {}) {
    const sid = p.providerSession?.id
    if (p.kind !== 'explicit' || p.agent !== 'claude' || p.providerSession?.key !== 'session_id' ||
        typeof sid !== 'string' || !sessionId.test(sid)) throw refuse()
    if (p.agentArgs?.trim?.() || p.accountEnv != null || p.command != null ||
        (p.launchPreferences && Object.values(p.launchPreferences).some(v => v != null && v !== '')))
      throw new RpcError('agent_session_resume_not_authorized', 'Use the host launch settings to resume this conversation.')
    const id = sid.toLowerCase(), key = worktreeId(p.worktree)
    const place = history.place(key)
    if (!place) throw refuse()
    const guard = () => { if (history.place(key)?.root !== place.root) throw refuse() }
    const active = pending.get(id)
    if (active) {
      if (active.key !== key) throw refuse()
      const { terminal } = await active.task
      guard()
      return { terminal, disposition: 'adopted' }
    }
    const task = (async () => {
      const found = existing(key, id)
      if (found) return found
      const row = await history.match(key, id)
      guard()
      if (!row) throw refuse()
      const already = existing(key, id)
      if (already) return already
      const { tab } = await tabs.createTerminal({ worktree: key, agent: 'claude', select: p.presentation !== 'background', title: row.title },
        { cwd: row.cwd, earlier: { id: row.sessionId, transcript: row.filePath, config: history.config }, guard })
      const { terminal } = tabs.resolvePane({ worktreeId: key, paneKey: tab.parentTabId + ':' + tab.leafId })
      if (!terminal) throw uncertain()
      return { disposition: 'created', terminal }
    })()
    pending.set(id, { key, task })
    try { return await task } finally { pending.delete(id) }
  }
  return { ensure }
}
