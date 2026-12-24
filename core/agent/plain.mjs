// What a tool was given, in words a person reads: never the JSON around it.
const obj = v => v !== null && typeof v === 'object'
const SUBJECT = ['command', 'file_path', 'path', 'url', 'pattern']

// The member that says what the call is about: its command, its file, its address.
export const subjectOf = input => obj(input) ? SUBJECT.find(k => typeof input[k] === 'string' && input[k].trim()) ?? null : null

function value(v, pad) {
  if (typeof v === 'string') return v.includes('\n') ? '\n' + v.replace(/^/gm, pad + '  ') : v
  if (!obj(v)) return String(v)
  const inner = lines(v, pad + '  ')
  return inner ? '\n' + inner : '（空）'
}
// One line for each member; what is inside a member stands under it, further in.
export function lines(input, pad = '') {
  return Object.entries(input).filter(([, v]) => v !== undefined).map(([k, v]) => {
    const said = value(v, pad)
    return pad + (Array.isArray(input) ? '- ' : k + '：') + said
  }).join('\n')
}
export function plain(input) {
  if (!obj(input)) return input == null ? '' : String(input)
  const subject = subjectOf(input)
  if (!subject) return lines(input)
  const { [subject]: head, ...rest } = input
  return [head, lines(rest)].filter(Boolean).join('\n')
}

// The tools that change a file, and what their members are called on a card.
const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit'])
const WORDS = { old_string: '原本', new_string: '改成', content: '內容', replace_all: '全部取代', edits: '改動' }
export const isFileTool = tool => FILE_TOOLS.has(tool)
export function worded(tool, input) {
  if (!isFileTool(tool)) return input
  const say = v => Array.isArray(v) ? v.map(say) : !obj(v) ? v === true ? '是' : v === false ? '否' : v === '' ? '（空）' : v
    : Object.fromEntries(Object.entries(v).map(([k, x]) => [Object.hasOwn(WORDS, k) ? WORDS[k] : k, say(x)]))
  return say(input)
}
export const nameOf = path => path.split('/').filter(Boolean).at(-1) ?? path

// What a call to one of these tools would do, a line for each part: the file, and how each text begins.
// A text cut short says how much is not there. Null for any other call.
const START = 60, SHOWN = 3
export function gist(tool, input) {
  if (!isFileTool(tool) || !obj(input) || typeof input.file_path !== 'string' || !input.file_path.trim()) return null
  const start = text => {
    const all = Array.from(text), head = all.slice(0, START).join('').trim().replace(/\s*\n\s*/g, ' ↵ ')
    return (head || (all.length ? '（空白）' : '（空）')) + (all.length > START ? '…（後面還有 ' + (all.length - START) + ' 字）' : '')
  }
  const name = nameOf(input.file_path), folder = input.file_path.slice(0, input.file_path.lastIndexOf('/')) || '/'
  const { file_path: _file, content, edits, ...one } = input
  const changes = Array.isArray(edits) ? edits.filter(obj) : [one], told = [name + '（在 ' + folder + '）']
  if (typeof content === 'string') told.push('內容：' + start(content))
  for (const change of changes.slice(0, SHOWN)) {
    for (const k of ['old_string', 'new_string']) if (typeof change[k] === 'string') told.push(WORDS[k] + '：' + start(change[k]))
    if (change.replace_all === true) told.push(WORDS.replace_all + '：是')
  }
  if (changes.length > SHOWN) told.push('後面還有 ' + (changes.length - SHOWN) + ' 處改動')
  const known = ['old_string', 'new_string', 'replace_all'], more = Object.keys(one).filter(k => !known.includes(k)).length
  if (more) told.push('另有 ' + more + ' 項要展開才看得到')
  return told
}

// The start of one text member of JSON that may have been cut short.
export function leading(json, names) {
  const m = new RegExp(`"(?:${names.join('|')})":"((?:[^"\\\\]|\\\\(?:u[0-9a-f]{4}|[^u]))*)`, 'i').exec(json)
  try { return m ? JSON.parse('"' + m[1] + '"') : '' } catch { return '' }
}
export { SUBJECT }
