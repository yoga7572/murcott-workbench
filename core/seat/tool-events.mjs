import { createHash } from 'node:crypto'

const dispositions = new Map([
  ['PreToolUse','tool_start'], ['PostToolUse','tool_end'], ['PostToolUseFailure','tool_failed']
])
export const toolDisposition = name => dispositions.get(name)
const cap = 16 * 1024
const bytes = value => Buffer.byteLength(JSON.stringify(value))

// The marker counts toward the code-point limit. Stop iterating at the limit,
// even when the incoming hook contains several megabytes of text.
function clip(value, limit) {
  let end = 0, previous = 0, n = 0
  for (const c of value) {
    if (++n > limit) return value.slice(0,previous) + '…'
    previous = end; end += c.length
  }
  return value
}

function bounded(value) {
  const root = {}, buckets = [], budget = {floor:0, actual:0}
  let truncated = false
  function reserve(floor, actual = floor) {
    if (budget.floor + floor > cap) return false
    budget.floor += floor; budget.actual += actual
    return true
  }
  function visit(v,parent,k,depth,edge) {
    if (typeof v === 'string') {
      const text = clip(v,2000), size = bytes(text)
      if (!reserve(edge + Math.min(size,bytes('…')), edge + size)) return false
      parent[k] = text
      if (size > bytes('…')) (buckets[[...text].length] ??= []).push([parent,k])
      truncated ||= text !== v
    } else if (v && typeof v === 'object' && depth < 6) {
      if (!reserve(edge+2)) return false
      const arr = Array.isArray(v), out = parent[k] = arr ? [] : Object.create(null)
      let n = 0
      for (const key in v) {
        if (!Object.hasOwn(v,key)) continue
        if ((arr && n === 20) ||
            !visit(v[key],out,key,depth+1,(n ? 1 : 0) + (arr ? 0 : bytes(key)+1))) {
          truncated = true; break
        }
        n++
      }
    } else {
      const primitive = v && typeof v === 'object' ? null : v
      if (!reserve(edge + bytes(primitive))) return false
      parent[k] = primitive; truncated ||= primitive !== v
    }
    return true
  }
  visit(value,root,'value',0,0)
  // Visit the longest remaining string first. The floor reserves enough space
  // for every key, delimiter, and final marker: even a key-only map must fit.
  for (let n = buckets.length-1; budget.actual > cap && n >= 1; n--) {
    for (const [parent,k] of buckets[n] ?? []) {
      const old = parent[k]
      const next = n > 2 ? clip(old,Math.floor(n/2)) : '…'
      parent[k] = next; budget.actual += bytes(next)-bytes(old); truncated = true
      if (bytes(next) > bytes('…')) (buckets[[...next].length] ??= []).push([parent,k])
      if (budget.actual <= cap) break
    }
  }
  return {value:root.value,truncated}
}

// Serialize generic JSON in the same order as JSON.stringify. An iterative
// traversal also handles a very deep original without logging or storing it.
function* jsonChunks(value) {
  const stack = []
  let v = value
  for (;;) {
    if (v !== undefined) {
      if (v !== null && typeof v === 'object') {
        const array = Array.isArray(v)
        yield array ? '[' : '{'
        stack.push({v, array, keys:array ? null : Object.keys(v), i:0})
      } else yield JSON.stringify(v)
    }
    if (!stack.length) break
    const top = stack.at(-1), i = top.i++
    if (i === (top.array ? top.v.length : top.keys.length)) {
      yield top.array ? ']' : '}'; stack.pop(); v = undefined
    } else {
      if (i) yield ','
      if (top.array) v = top.v[i]
      else { const k = top.keys[i]; yield JSON.stringify(k)+':'; v = top.v[k] }
    }
  }
}

export function* toolOutput(e) {
  if (e.hook_event_name === 'PostToolUseFailure') {
    if (typeof e.error === 'string') yield e.error
    return
  }
  const r = e.tool_response
  if (r === undefined) return
  if (e.tool_name === 'Bash' && (typeof r?.stdout === 'string' || typeof r?.stderr === 'string')) {
    if (r.stdout && typeof r.stdout === 'string') yield r.stdout
    if (r.stderr && typeof r.stderr === 'string') {
      if (typeof r.stdout === 'string' && r.stdout && !r.stdout.endsWith('\n')) yield '\n'
      yield r.stderr
    }
  } else if (e.tool_name === 'Read' && typeof r?.file?.content === 'string') yield r.file.content
  else yield* jsonChunks(r)
}

export function describeOutput(event, preview) {
  const hash = createHash('sha256')
  let byteLength = 0, prefix = 0, matching = preview !== undefined
  for (const chunk of toolOutput(event)) {
    hash.update(chunk); byteLength += Buffer.byteLength(chunk)
    if (!matching) continue
    let i = 0
    while (i < chunk.length && prefix < preview.length && chunk[i] === preview[prefix]) { i++; prefix++ }
    matching = i === chunk.length && prefix < preview.length
  }
  // The structured preview can omit a branch or insert an ellipsis mid-text.
  // BoundedPayload.head is a prefix of the original, never such a splice.
  if (preview && prefix && /[\uD800-\uDBFF]/u.test(preview[prefix-1]) &&
      /[\uDC00-\uDFFF]/u.test(preview[prefix] ?? '')) prefix--
  return {byteLength, digest:hash.digest('hex'), ...(preview === undefined ? {} : {prefix})}
}

export function storedHook(e) {
  if (!toolDisposition(e.hook_event_name)) return e
  const row = {hook_event_name:e.hook_event_name}, cuts = {}
  for (const k of ['session_id','prompt_id','tool_name','tool_use_id','agent_id','transcript_path','cwd','model']) {
    if (typeof e[k] === 'string') row[k] = e[k]
  }
  if (Number.isFinite(e.duration_ms)) row.duration_ms = e.duration_ms
  if (typeof e.is_interrupt === 'boolean') row.is_interrupt = e.is_interrupt
  for (const k of ['tool_input','tool_response']) {
    if (!Object.hasOwn(e,k)) continue
    const part = bounded(e[k]); row[k] = part.value
    if (part.truncated) cuts[k] = true
  }
  if (typeof e.error === 'string') {
    row.error = clip(e.error,4096)
    if (row.error !== e.error) cuts.error = true
  }
  if (Object.keys(cuts).length) row._truncated = cuts
  // The display contract requires the length and SHA of the ORIGINAL output,
  // which the journal must not recover from the spool or a transcript.
  if ((e.hook_event_name === 'PostToolUse' && cuts.tool_response) ||
      (e.hook_event_name === 'PostToolUseFailure' && cuts.error)) {
    const {prefix,...original} = describeOutput(e,[...toolOutput(row)].join(''))
    row._originalOutput = original; row._outputPrefix = prefix
  }
  return row
}
