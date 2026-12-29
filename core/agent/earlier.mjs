// Adapted from Alma (MIT). Copyright (c) 2025-2026 yetone. License: core/agent/LICENSE-alma
import { constants as C } from 'node:fs'
import * as fs from 'node:fs/promises'
import { RpcError } from '../rpc/host.mjs'
import { homedir } from 'node:os'
import { isAbsolute, join, normalize } from 'node:path'
import { codexSources } from './earlier-codex.mjs'

export const sessionId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const sliceBytes = 64 * 1024, openingBytes = 16 * 1024 * 1024
const encoded = path => path.replace(/[^a-zA-Z0-9]/g, '-')
const oneLine = s => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > 120 ? t.slice(0, 119).replace(/[\uD800-\uDBFF]$/, '') + '…' : t
}
// What the CLI itself writes in the person's place begins with one of these.
const OWN = /^<(?:local-command-|command-|bash-|system-reminder|task-notification)/
const COMMAND = /<command-name>\s*([^<]+?)\s*<\/command-name>/, ARGS = /<command-args>([\s\S]*?)<\/command-args>/
// { text, bare }: bare is a command and nothing with it, which says little of what it was about.
export function askOf(o, fullText = false) {
  const show = fullText === true ? s => s.replace(/\s+/g, ' ').trim() : oneLine
  if (o.type !== 'user' || o.isMeta || o.isSidechain) return null
  const parts = o.message?.content
  if (Array.isArray(parts) && parts.some(p => p?.type === 'tool_result')) return null
  const raw = typeof parts === 'string' ? parts : Array.isArray(parts)
    ? parts.filter(p => p?.type === 'text' && typeof p.text === 'string').map(p => p.text).join(' ') : ''
  const text = raw.replace(/\[Image #\d+\]/g, '').trim(), command = OWN.test(text) && COMMAND.exec(text)
  if (command) {
    const args = ARGS.exec(text)?.[1].trim() ?? ''
    return { text: show(command[1] + ' ' + args), bare: !args }
  }
  const shown = OWN.test(text) ? '' : show(text.replace(/<\/?pasted_content\b[^>]*>/g, ' '))
  return shown ? { text: shown, bare: false } : null
}
// What is wanted of a row; the rest of it, pictures and answers of tools, is not kept in memory.
function row(line) {
  const o = JSON.parse(line), m = o?.message
  if (!o || typeof o !== 'object') return null
  const { type, cwd, entrypoint, isSidechain, isMeta, sessionId, timestamp, gitBranch, uuid, customTitle, aiTitle, summary } = o
  let content
  if (type === 'user' && typeof m?.content === 'string') content = m.content.slice(0, 4000)
  else if (type === 'user' && Array.isArray(m?.content)) content = m.content.filter(p => p?.type === 'text' || p?.type === 'tool_result')
    .map(p => ({ type: p.type, text: typeof p.text === 'string' ? p.text.slice(0, 4000) : undefined }))
  return { type, cwd, entrypoint, isSidechain, isMeta, sessionId, timestamp, gitBranch, uuid, customTitle, aiTitle, summary,
    message: m && { id: m.id, model: m.model, usage: m.usage, content } }
}
const iso = s => typeof s === 'string' && Number.isFinite(Date.parse(s)) ? new Date(s).toISOString() : null
// A CLI at work only adds to the end; what was there when the reading began is still what was read.
export const grew = (a, b) => a.dev === b.dev && a.ino === b.ino && b.size >= a.size
const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs

async function readAt(fd, pos, len) {
  const buf = Buffer.alloc(len)
  let n = 0
  while (n < len) {
    const { bytesRead } = await fd.read(buf, n, len - n, pos + n)
    if (!bytesRead) break
    n += bytesRead
  }
  return buf.subarray(0, n).toString('utf8')
}

function parsed(lines) {
  const rows = []
  let broken = false
  for (const line of lines) {
    if (!line.trim()) continue
    try { const o = row(line); if (o) rows.push(o) } catch { broken = true }
  }
  return { rows, broken }
}

// Never interpret the text of a prompt as transcript metadata.
function metadata(rows, id, full, exact) {
  const cwds = new Set(), messages = [], counts = new Map(), seen = new Set()
  let custom = '', given = '', summary = '', first = null, bare = null, created = null, updated = null, model = null, branch = null, count = 0
  let exactUsage = full, terminalOrigin = false
  function countOnce(key) { if (!key || !seen.has(key)) count++; if (key) seen.add(key) }
  for (const o of rows) {
    if (!o || typeof o !== 'object') continue
    if (o.isSidechain || /^sdk(?:-|$)/i.test(o.entrypoint ?? '') ||
        (o.sessionId != null && String(o.sessionId).toLowerCase() !== id.toLowerCase())) return null
    if (o.entrypoint === 'cli') terminalOrigin = true
    if (typeof o.cwd === 'string') cwds.add(o.cwd)
    if (o.type === 'custom-title' && typeof o.customTitle === 'string') custom = oneLine(o.customTitle)
    // The name the CLI finds for it, said again and again as it goes on.
    if (o.type === 'ai-title' && typeof o.aiTitle === 'string') given = oneLine(o.aiTitle)
    if (o.type === 'summary' && typeof o.summary === 'string' && !summary) summary = oneLine(o.summary)
    const stamp = iso(o.timestamp)
    if (stamp) { created ??= stamp; updated = stamp }
    if (typeof o.gitBranch === 'string' && o.gitBranch) branch = o.gitBranch
    const ask = askOf(o)
    if (ask) {
      if (ask.bare) bare ??= ask.text; else first ??= ask.text
      if (messages.length < 4) messages.push({ role: 'user', text: ask.text, timestamp: stamp })
      countOnce(o.uuid && 'user:' + o.uuid)
    }
    if (o.type === 'assistant' && !o.isMeta) {
      countOnce(o.message?.id && 'assistant:' + o.message.id)
      if (typeof o.message?.model === 'string') model = o.message.model
      const u = o.message?.usage, mid = o.message?.id
      if (!u || !mid) { exactUsage = false; continue }
      const vector = ['input_tokens','output_tokens','cache_creation_input_tokens','cache_read_input_tokens'].map(k => u[k])
      if (vector.some(n => !Number.isSafeInteger(n) || n < 0)) { exactUsage = false; continue }
      if (counts.has(mid) && counts.get(mid).some((n,i) => n !== vector[i])) exactUsage = false
      counts.set(mid, vector)
    }
  }
  first ??= bare
  if (!first || !cwds.size || (!full && !terminalOrigin)) return null
  const total = [...counts.values()].flat().reduce((a,b) => a+b, 0)
  return { cwds: [...cwds], title: custom || given || summary || first, titleKind: custom || given || summary ? 'named' : 'fallback',
    createdAt: exact ? created : null, updatedAt: exact ? updated : null, model, branch, previewMessages: messages,
    // Zero means not calculated, not zero usage. Never put a sampled lower bound in either counter.
    // The page can offer Resume from the observed human question even without a message count.
    messageCount: exact ? count : 0, totalTokens: exact && exactUsage && Number.isSafeInteger(total) ? total : 0 }
}

export function openEarlier({ places, held = () => new Set(), env = process.env, io = fs, interrupted = () => false,
  sampleBudget = Infinity, selectedHome = '', codexLimits = {} }) {
  const home = env.HOME || env.USERPROFILE || (env === process.env ? homedir() : null)
  const config = env.CLAUDE_CONFIG_DIR || (home && join(home, '.claude'))
  const standard = env.CODEX_HOME || (home && join(home, '.codex'))
  const codexCache = new Map()
  const { cacheEntries=5000, ...codexScanLimits }=codexLimits
  const codexMemory={
    get(key) {
      const value=codexCache.get(key)
      if(value) { codexCache.delete(key);codexCache.set(key,value) }
      return value
    },
    set(key,value) {
      codexCache.delete(key)
      if(cacheEntries<=0) return
      codexCache.set(key,value)
      while(codexCache.size>cacheEntries) codexCache.delete(codexCache.keys().next().value)
    }
  }
  let revision = 0, codexHome, selected
  function selectCodexHome(value) {
    selected = Boolean(value)
    codexHome = !selected ? standard : typeof value !== 'string' ? '' :
      value.startsWith('~/') && home ? join(home, value.slice(2)) : value
    codexCache.clear()
    revision++
  }
  selectCodexHome(selectedHome)
  const cache = new Map(), openings = new Map(), flights = new Map()
  const samples = new WeakMap(), charges = new Map()
  let sampleBytes = 0
  function drop(m, k) {
    const old = m.get(k)
    sampleBytes -= charges.get(old)?.cost ?? 0
    charges.delete(old); m.delete(k)
  }
  function save(map, key, value, cost) {
    // The text scanner retains only a small working set even for picture-heavy opening samples.
    if (map.has(key)) drop(map, key)
    if (cost > sampleBudget) return
    while (sampleBytes + cost > sampleBudget && charges.size) {
      const other = charges.values().next().value
      drop(other.table, other.key)
    }
    if (map.size >= 5000) drop(map, map.keys().next().value)
    if (Number.isFinite(sampleBudget)) {
      charges.set(value, {table:map, key, cost}); sampleBytes += cost
    }
    map.set(key, value)
  }
  let closed = false
  const stop = () => { if (closed || interrupted()) throw Error('Agent Session History scan was cancelled') }
  const real = path => typeof path === 'string' && isAbsolute(path) ? io.realpath(path).catch(() => null) : null
  // The rows up to the first question, however large the pictures in it. The CLI only adds to the end of
  // the file, so this part is read once.
  async function opening(fd, st, file) {
    const known = openings.get(file)
    if (known && known.ino === st.ino && known.dev === st.dev && known.end <= st.size) return known
    const most = Math.min(st.size, openingBytes)
    for (let size = Math.min(most, 2 * sliceBytes); ; size = Math.min(most, size * 4)) {
      stop()
      const text = await readAt(fd, 0, size), cut = size < st.size ? text.lastIndexOf('\n') + 1 : text.length
      const { rows, broken } = parsed(text.slice(0, cut).split('\n'))
      if (size < most && !rows.some(askOf)) continue
      const found = { ino: st.ino, dev: st.dev, end: Buffer.byteLength(text.slice(0, cut)), rows, broken,
        // Said in a row too long to be read whole.
        excluded: /"entrypoint"\s*:\s*"sdk(?:-|")|"isSidechain"\s*:\s*true/i.test(text.slice(cut)) }
      // Else the opening itself may still grow.
      if (!rows.some(askOf) || !text.slice(0, cut).endsWith('\n')) return found
      save(openings,file,found,4 * found.end + 512 * rows.length + 256)
      return found
    }
  }
  async function transcript(dir, file, id) {
    const before = await io.lstat(file)
    if (!before.isFile() || await real(dir) !== dir) return null
    const last = cache.get(file)
    if (last && same(last.stat, before)) return last.value
    if (last && (before.size <= last.stat.size || before.ino !== last.stat.ino || before.dev !== last.stat.dev)) drop(openings,file)
    const fd = await io.open(file, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK)
    try {
      const st = await fd.stat()
      if (!st.isFile() || !grew(before, st) || await real(file) !== file) throw Error('Session changed during scan')
      stop()
      const { rows, end, broken, excluded } = await opening(fd, st, file)
      // Later ones only from the end, where the CLI says the name again.
      const from = Math.max(end, st.size - sliceBytes), full = from === end
      const late = parsed(end < st.size ? (await readAt(fd, from, st.size - from)).split('\n').slice(full ? 0 : 1) : [])
      const data = excluded ? null : metadata([...rows, ...late.rows], id, full, full && !broken && !late.broken)
      if (!grew(st, await fd.stat()) || !grew(st, await io.lstat(file)) || await real(file) !== file) throw Error('Session changed during scan')
      stop()
      const value = data && { ...data, filePath: file, sessionId: id, modifiedAt: st.mtime.toISOString() }
      if (value) samples.set(value, st)
      save(cache,file,{ stat:st, value },512 + (Number.isFinite(sampleBudget) && value ? 4 * JSON.stringify(value).length : 0))
      return value
    } finally { await fd.close() }
  }
  async function projectOwners(here,scopes,issue,agent) {
    const scoped = scopes && await Promise.all(scopes.map(async s => [s, await real(s)]))
    const byDir = new Map()
    for (const place of here) {
      stop()
      let root, error
      try {
        if (typeof place.root === 'string' && isAbsolute(place.root)) root = await io.realpath(place.root)
      } catch (err) { error = err }
      if (scoped && !scoped.some(([s, r]) => s === place.root || (r && r === root))) continue
      if (!root || !(await io.stat(root).catch(err => { error = err }))?.isDirectory()) {
        issue(place.root, error ?? {code:'ENOTDIR'}, agent)
        continue
      }
      const aliases = new Set([root, place.root, ...(scoped ?? []).filter(([, r]) => r === root).map(([s]) => s)])
      // System aliases can disappear when a project was registered by its canonical spelling.
      const short = root.replace(/^\/private(?=\/(?:tmp|var|etc)(?:\/|$))/, '')
      if (short !== root && await real(short) === root) aliases.add(short)
      for (const alias of aliases) {
        const name = encoded(normalize(alias))
        const list = byDir.get(name) ?? []
        list.push({ ...place, given: place.root, root, aliases: [...aliases] })
        byDir.set(name, list)
      }
    }
    return byDir
  }
  async function codexConversation(id) {
    if (typeof id!=='string' || !sessionId.test(id) || !codexHome || closed) return null
    const version=revision
    const checkSource=()=>{ stop(); if (revision!==version) throw Error('Source changed') }
    const found=[]
    try {
      const owners=await projectOwners(places(),null,()=>{},'codex')
      if (!owners.size) return null
      await codexSources({home:codexHome,selected,owners,io,stop:checkSource,search:false,since:-Infinity,found,warn:()=>{},lookup:id})
      checkSource()
      const source=found[0]
      if (!source) return null
      const {owner,meta,file,packed,identity}=source
      const still=()=>!closed && !interrupted() && revision===version && places().some(p=>p.id===owner.id && p.root===owner.given)
      if (!still()) return null
      if (packed) return {refused:'packed'}
      if (meta.history_mode!=='paginated') return {refused:'legacy'}
      return {id:meta.id,path:file,cwd:owner.root,still,identity}
    } catch { return null }
  }
  async function discover(scopes, agents, search, since, version) {
    stop()
    const here = places(), found = [], issues = []
    if (!here.length) return { found, issues }
    const issue = (path, err, agent = 'claude') => {
      const reason = { ENOENT: 'Registered project folder is missing.', ENOTDIR: 'Expected a folder.',
        EACCES: 'Permission denied reading history.', EPERM: 'Permission denied reading history.',
        SOURCE_MISSING: 'The selected Codex folder or its sessions folder is missing.',
        EINVAL: 'Choose an absolute history folder path.',
        ELOOP: 'History folder is a link.', LIMIT: 'Only part of the Codex history could be scanned.',
        PARTIAL: 'Some Codex history records could not be read.' }[err.code]
      issues.push({agent, executionHostId: 'local', kind: 'scope', path,
        message: reason || 'Could not read history (' + (err.code || 'invalid path') + ').'})
    }
    const byDir = await projectOwners(here,scopes,issue,agents[0])
    if (!byDir.size) return { found, issues }
    if (agents.includes('codex') && (codexHome || selected)) {
      const checkSource=()=>{ stop(); if (revision!==version) throw Error('Source changed') }
      checkSource()
      await codexSources({ home:codexHome, selected, owners:byDir, io, stop:checkSource, search, since, found,
        warn:err => issue('',err,'codex'), memory:codexMemory, options:codexScanLimits })
    }
    if (!agents.includes('claude') || !config) return { found, issues }
    let base
    try {
      if (!isAbsolute(config)) throw Object.assign(Error(), {code:'EINVAL'})
      base = await io.realpath(config)
    } catch (err) {
      // Providers create their history lazily. A missing provider is normal on a fresh machine.
      if (err.code !== 'ENOENT') issue(config, err)
      return { found, issues }
    }
    for (const [name, allowed] of byDir) {
      stop()
      const dir = join(base, 'projects', name)
      let entries
      try {
        if (await io.realpath(dir) !== dir) throw Object.assign(Error(), {code:'ELOOP'})
        entries = await io.readdir(dir, { withFileTypes: true })
      } catch (err) { if (err.code !== 'ENOENT') issue(dir, err); continue }
      for (let i = 0; i < entries.length; i += 12) {
        stop()
        await Promise.all(entries.slice(i, i + 12).map(async entry => {
          if (!entry.isFile() || !entry.name.endsWith('.jsonl')) return
          const id = entry.name.slice(0, -6)
          if (!sessionId.test(id)) return
          const file = join(dir, entry.name)
          const d = await transcript(dir, file, id).catch(err => { issue(file, err); return null })
          if (!d) return
          const { cwds, ...data } = d
          const paths = await Promise.all(cwds.map(real))
          // The folder it was begun in: the CLI goes into others as it works, and says so in later rows.
          for (const owner of allowed.filter(p => paths[0] === p.root)) found.push({ owner, stat: samples.get(d), row: { ...data, id: 'claude:' + id, executionHostId: 'local', executionHostPlatform: process.platform,
            agent: 'claude', cwd: owner.root, cwdAliases: [...new Set([...owner.aliases, ...cwds.filter((_, i) => paths[i] === owner.root)])], codexHome: null,
            queuedMessageCount: 0, subagentTranscriptCount: 0, subagent: null, resumeCommand: 'claude --resume ' + id } })
        }))
      }
    }
    stop()
    return { found, issues }
  }
  async function scan(scopes, agents = ['claude', 'codex'], search = false, since = -Infinity) {
    stop()
    const version = revision
    const key = JSON.stringify([version, scopes, agents, search, since]), active = flights.get(key)
    if (active) return active
    const empty=()=>({found:[],issues:[]})
    const task = discover(scopes, agents, search, since, version)
      .then(result=>version===revision ? result : empty(),err=>{ if (version!==revision) return empty(); throw err })
      .finally(() => flights.delete(key))
    flights.set(key, task)
    return task
  }
  async function listed(args = {}) {
    const unscoped = args.scopeOnly !== true && (args.scopePaths == null || (Array.isArray(args.scopePaths) && !args.scopePaths.length))
    const scopes = unscoped ? null : Array.isArray(args.scopePaths)
      ? [...new Set(args.scopePaths.filter(p => typeof p === 'string' && isAbsolute(p)).slice(0, 64))].sort() : []
    const version=revision
    const result = await scan(scopes)
    const { found, issues } = version===revision ? result : {found:[],issues:[]}
    stop()
    const current = places(), skip = held(), rows = new Map()
    for (const { owner, row } of found) {
      if (!current.some(p => p.id === owner.id && p.root === owner.given) ||
          (row.agent === 'claude' && skip.has(row.sessionId.toLowerCase()))) continue
      const old = rows.get(row.id)
      if (!old || old.modifiedAt < row.modifiedAt) rows.set(row.id, row.readOnly ? {...row, filePath:''} : row)
    }
    let sessions = [...rows.values()].sort((a,b) => b.modifiedAt.localeCompare(a.modifiedAt) || a.id.localeCompare(b.id))
    if (!args.unlimited && Number.isSafeInteger(args.limit) && args.limit >= 0) sessions = sessions.slice(0,args.limit)
    // The paired client supplies its own routing label, not a filesystem location or authority.
    const label = args.executionHostId
    if (typeof label === 'string' && label.length <= 512 && label.length && !/[\p{Cc}]/u.test(label)) {
      sessions = sessions.map(r => ({ ...r, executionHostId: label }))
      return { sessions, issues: issues.map(r => ({ ...r, executionHostId: label })), scannedAt: new Date().toISOString() }
    }
    return { sessions, issues, scannedAt: new Date().toISOString() }
  }
  const place = id => !closed && places().find(p => p.id === id)
  async function match(key, id) {
    const p = place(key)
    if (!p) return null
    const { found } = await scan([p.root], ['claude'])
    if (place(key)?.root !== p.root) return null
    return found.find(f => f.owner.id === key && f.row.sessionId.toLowerCase() === id)?.row ?? null
  }
  return { list: listed, searchSources: scan, codexConversation, config, get codexHome(){return codexHome},
    get codexSelected(){return selected}, selectCodexHome, place, match,
    // Only where the person has set it: told its own usual folder this way, the CLI looks elsewhere for
    // its sign-in and its settings, and takes the person for a new one.
    env: env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: config } : {},
    async prepare(p = {}) {
      if (!p.fork && !p.sourceChat && p.agent === 'claude' && typeof p.sessionId === 'string' && sessionId.test(p.sessionId)) {
        const { found } = await scan(null, ['claude'])
        if (found.some(f => place(f.owner.id)?.root === f.owner.given && f.row.sessionId === p.sessionId && f.row.filePath === p.filePath))
          return { useRealCodexHome: false }
      }
      throw new RpcError('agent_session_resume_not_authorized', 'This conversation is not available for terminal resume.')
    },
    close() { closed = true; codexCache.clear(); cache.clear(); openings.clear(); charges.clear() } }
}
