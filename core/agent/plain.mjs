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

// The start of one text member of JSON that may have been cut short.
export function leading(json, names) {
  const m = new RegExp(`"(?:${names.join('|')})":"((?:[^"\\\\]|\\\\(?:u[0-9a-f]{4}|[^u]))*)`, 'i').exec(json)
  try { return m ? JSON.parse('"' + m[1] + '"') : '' } catch { return '' }
}
export { SUBJECT }
