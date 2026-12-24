// The colours the page draws its terminals in, as it reports them (terminal.setViewerColors). The
// terminal backend answers a program's question for them (OSC 10, 11, 12); a wrong answer is worse than
// an old one, so a report that cannot be read changes nothing.
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i
const hex = value => {
  if (typeof value !== 'string' || !HEX.test(value.trim())) return null
  const digits = value.trim().slice(1).toLowerCase()
  return '#' + (digits.length === 3 ? [...digits].map(d => d + d).join('') : digits)
}
const triple = value => Array.isArray(value) && value.length === 3 &&
  value.every(n => Number.isInteger(n) && n >= 0 && n <= 255)
  ? '#' + value.map(n => n.toString(16).padStart(2, '0')).join('') : null

// { fg, bg, cursor? } as the backend takes them, or null.
export function viewerColors({ colors, attributes } = {}) {
  const fg = hex(colors?.foreground), bg = hex(colors?.background), cursor = triple(attributes?.cursor)
  return fg && bg ? { fg, bg, ...(cursor ? { cursor } : {}) } : null
}
