import { readdirSync, readFileSync, constants } from 'node:fs'
import { join } from 'node:path'

// Canonical JSON comparison preserves arrays, null and absence; sorts nested
// object keys without constructing objects from potentially special key names.
export function paramsKey(value) {
  if (Array.isArray(value)) return '[' + value.map(paramsKey).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + paramsKey(value[k])).join(',') + '}'
  }
  return JSON.stringify(value)
}
export function fixtureFiles(dir, suffix, warnings) {
  if (!dir) return []
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith(suffix))
      .map(entry => entry.name).sort()
  } catch (err) {
    if (err.code !== 'ENOENT') warnings.push({ file: suffix, message: 'Cannot read fixture directory' })
    return []
  }
}
export function fixtureText(dir, file, warnings) {
  try { return readFileSync(join(dir, file), { encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW }) }
  catch { warnings.push({ file, message: 'Cannot read fixture file' }); return null }
}
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const usable = (value, stream) => object(value) &&
  (stream ? Array.isArray(value.events) : Object.hasOwn(value, 'result'))

export function loadDemo(dir, warnings) {
  const methods = new Map()
  for (const file of fixtureFiles(dir, '.json', warnings)) {
    const text = fixtureText(dir, file, warnings)
    if (text === null) continue
    try {
      const doc = JSON.parse(text)
      if (!object(doc)) throw Error('object required')
      for (const [method, value] of Object.entries(doc)) {
        if (object(value)) methods.set(method, value)
        else warnings.push({ file, message: 'Invalid demo entry' })
      }
    } catch { warnings.push({ file, message: 'Invalid demo JSON' }) }
  }
  return (method, params, stream) => {
    const value = methods.get(method)
    if (!value) return undefined
    const rows = Array.isArray(value.byParams) ? value.byParams : []
    const match = rows.find(row => usable(row, stream) && paramsKey(row.params) === paramsKey(params))
    return match ?? (usable(value, stream) ? value : undefined)
  }
}
