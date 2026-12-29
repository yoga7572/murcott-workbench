// A task launches a CLI directly. It does not own a chat seat, and no launch option says
// which model actually submitted the receipt. Use only the CLI message that made that call.
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { HOST_VERSION } from '../host-engine.mjs'
import { anchor, read } from '../project-links/files.mjs'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const modelId = /^(?:(?:[a-z]{2}|global)\.)?(?:anthropic\.)?claude-[a-z0-9][a-z0-9._-]{0,77}(?:[:@][0-9]+)?(?:\[[0-9]+[mk]\])?$/i
const parse = line => { try { return JSON.parse(line) } catch { return null } }
const plain = content => typeof content === 'string' ? content :
  Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' ? content[0].text : null

function evidence(text, session, cwd, byPrompt) {
  const chain = new Set(), calls = new Map(), found = []
  let dispatch
  for (const line of text.split('\n')) {
    const row = parse(line)
    if (!row || row.sessionId !== session || row.cwd !== cwd || row.isSidechain || row.agentId ||
        row.forkedFrom || row.isMeta || row.isApiErrorMessage || row.isCompactSummary ||
        row.isVisibleInTranscriptOnly || row.agent_id || row.parentToolUseID ||
        row.entrypoint && row.entrypoint !== 'cli' || !uuid.test(row.uuid)) continue
    const { type, message } = row
    if (!message || message.role !== type) continue
    const parts = Array.isArray(message.content) ? message.content : []
    if (type === 'user' && !parts.some(p => p?.type === 'tool_result')) {
      const prompt = plain(message.content)
      if (!dispatch && (row.origin?.kind && row.origin.kind !== 'human' ||
          row.rowSource === 'harness' || typeof prompt !== 'string' || !byPrompt.has(prompt.trim()))) return []
      if (typeof prompt === 'string' && byPrompt.has(prompt.trim())) {
        if (dispatch) return []
        dispatch = byPrompt.get(prompt.trim())
        chain.add(row.uuid)
        continue
      }
    }
    if (!dispatch || !chain.has(row.parentUuid)) continue
    chain.add(row.uuid)
    if (type === 'assistant') {
      if (typeof message.model !== 'string' || !modelId.test(message.model)) continue
      for (const part of parts) {
        if (part?.type !== 'tool_use' || part.name !== 'Bash' || typeof part.id !== 'string' || !part.id) continue
        const cmd = part.input?.command
        if (typeof cmd !== 'string' ||
            /(?:^|[\n;|&])[ \t]*murcott[ \t]+receipt[ \t]+--(done|blocked)(?=$|[\s;|&<>])/.exec(cmd)?.[1].toUpperCase() !== dispatch.work) continue
        calls.set(part.id, calls.has(part.id) ? null : { parent:row.uuid, model:message.model })
      }
    } else if (type === 'user') {
      for (const part of parts) {
        const call = calls.get(part?.tool_use_id)
        if (!call || part.type !== 'tool_result' || part.is_error || row.parentUuid !== call.parent) continue
        const result = plain(part.content)
        if (typeof result !== 'string') continue
        for (const output of result.split('\n')) {
          const ack = parse(output)
          if (ack?.protocol === HOST_VERSION && Object.keys(ack).length === 3 && ack.inserted === true && ack.id === dispatch.receipt)
            found.push({ ref:dispatch.ref, model:call.model })
        }
      }
    }
  }
  return found
}

// Read only the exact checkout's native Claude folder, not the global history. The bounded
// source reader rejects non-regular files, links, oversized input and changes during a read.
// Cache only matched ids and model names; recheck the file set on refresh, including deletions.
function fromDirectory(home, cwd, byPrompt, cache) {
  const dir = cwd.replace(/[^A-Za-z0-9]/g,'-')
  if (dir.length > 200) return []
  const root = anchor(home), source = anchor(join(root.path,dir))
  const files = readdirSync(source.path).filter(name=>name.endsWith('.jsonl') && uuid.test(name.slice(0,-6)))
  if (files.length > 64) return []
  const receipts = [...byPrompt.values()].map(d=>d.receipt).join(',')
  const rows = [], fresh = []
  let bytes = 0
  for (const file of files) {
    const path = join(source.path,file), stat = lstatSync(path,{bigint:true})
    if (!stat.isFile() || stat.nlink !== 1n) continue
    const key = [root.id,source.id,stat.ino,stat.size,stat.ctimeNs,stat.mtimeNs,receipts].join('/')
    const old = cache.get(path)
    if (old?.key === key) rows.push(...old.rows)
    else {
      bytes += Number(stat.size)
      if (bytes > 8 * 1024 * 1024) return []
      fresh.push({path,file,key})
    }
  }
  for (const {path,file,key} of fresh) {
    const matched = evidence(read(source,file).text,file.slice(0,-6),cwd,byPrompt)
    if (cache.size >= 128) cache.delete(cache.keys().next().value)
    cache.set(path,{key,rows:matched})
    rows.push(...matched)
  }
  return rows
}

export function deliveryModels({ home, fleet, ledger }) {
  const cache = new Map()
  return task => {
    const dispatch = new Map(), groups = new Map(), models = new Map()
    for (const { command:c } of ledger.view(task).history) {
      if (c.kind === 'dispatch') dispatch.set(c.job,c)
      if (c.kind !== 'receipt' || c.seat !== 'claude' || !uuid.test(c.id)) continue
      const d = dispatch.get(c.job)
      if (!d || d.rev !== c.rev || d.gen !== c.gen || d.seat !== c.seat) continue
      const route = fleet.route(d.id)
      if (!route || route.task !== task || route.job !== d.job || fleet.status(d.id).phase !== 'sent') continue
      const cwd = route.tree.cwd
      if (!groups.has(cwd)) groups.set(cwd,new Map())
      groups.get(cwd).set(fleet.opening(d.id),{ref:d.id,receipt:c.id,work:c.work})
    }
    for (const [cwd,prompts] of groups) {
      try {
        for (const {ref,model} of fromDirectory(home,cwd,prompts,cache))
          models.set(ref,models.has(ref) ? null : model)
      } catch { /* Missing or incomplete evidence leaves a dispatch unknown. */ }
    }
    return models
  }
}
