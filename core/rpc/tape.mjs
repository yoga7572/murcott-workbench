import { fixtureFiles, fixtureText, paramsKey } from './demo.mjs'

const responseOK = r => r && typeof r === 'object' &&
  (r.ok === true && Object.hasOwn(r, 'result') ||
    r.ok === false && typeof r.error?.code === 'string' && typeof r.error?.message === 'string')

export function loadTape(dir, warnings) {
  const methods = new Map()
  function add(row) {
    const list = methods.get(row.method) ?? []
    list.push(row)
    methods.set(row.method, list)
  }
  for (const file of fixtureFiles(dir, '.jsonl', warnings)) {
    const text = fixtureText(dir, file, warnings)
    if (text === null) continue
    const subscriptions = new Map()
    for (const [i, line] of text.split(/\r?\n/).entries()) {
      if (!line.trim()) continue
      try {
        const row = JSON.parse(line)
        if (row?.k === 'call' && typeof row.method === 'string' && responseOK(row.response)) {
          add({ ...row, stream: false })
        } else if (row?.k === 'sub' && typeof row.method === 'string' &&
            (typeof row.sid === 'number' || typeof row.sid === 'string')) {
          const sub = { ...row, stream: true, events: [] }
          subscriptions.set(row.sid, sub)
          add(sub)
        } else {
          const sub = subscriptions.get(row?.sid)
          if (!sub) throw Error('unknown subscription')
          if (row.k === 'sub-event' && responseOK(row.response)) {
            sub.events.push({ response: row.response })
          } else if (row.k === 'sub-binary' && typeof row.b64 === 'string' &&
              /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(row.b64)) {
            sub.events.push({ binary: Buffer.from(row.b64, 'base64') })
          } else if (row.k === 'sub-end') {
            sub.events.push({ end: true })
            subscriptions.delete(row.sid)
          } else throw Error('invalid row')
        }
      } catch { warnings.push({ file, line: i + 1, message: 'Invalid tape row' }) }
    }
  }
  return (method, params, stream) => {
    const rows = methods.get(method)?.filter(row => row.stream === stream) ?? []
    const key = paramsKey(params)
    return rows.findLast(row => paramsKey(row.params) === key) ?? rows.at(-1)
  }
}
