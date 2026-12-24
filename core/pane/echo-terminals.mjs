import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'

// In-process terminal for view acceptance. Input is text, never a command.
export function createEchoTerminals({ ids = randomUUID, welcome = 'Murcott echo terminal', prompt = '> ' } = {}) {
  const live = new Map()
  const graphemes = new Intl.Segmenter(undefined, {granularity:'grapheme'})
  const lookup = handle => {
    const t = live.get(handle)
    if (!t) throw Object.assign(new Error('no_connected_pty'), {code:'no_connected_pty'})
    return t
  }
  const line = t => prompt + t.line
  function print(t, data) {
    if (!data) return
    const b = Buffer.from(data)
    for (const v of [...t.views]) v.data?.(b)
  }
  function finish(t, v, event) {
    if (v.closed) return
    t.views.delete(v)
    v.closed = event
    v.end?.(event)
    v.data = null; v.end = null
  }
  return {
    async create({ cwd, cols, rows, labels }) {
      const handle = ids()
      live.set(handle, {handle,cwd,cols,rows,labels:structuredClone(labels ?? {}),line:'',views:new Set()})
      return {handle}
    },
    async list() {
      return [...live.values()].map(({handle,cwd,labels}) => ({handle,cwd,labels:structuredClone(labels),alive:true}))
    },
    async inspect(handle) {
      return {alive:live.has(handle),exit:null,foreground:null,idle:live.has(handle),hasChildProcesses:false}
    },
    async attach(handle, {cols,rows,history}) {
      const t=lookup(handle), decoder=new StringDecoder('utf8')
      t.cols=cols; t.rows=rows
      const v={data:null,end:null,closed:null}
      t.views.add(v)
      let previousCR=false
      return {
        onData(fn) {
          if (v.closed) return
          v.data=fn
          if (history !== false) fn(Buffer.from(welcome + '\r\n' + line(t)))
        },
        onClose(fn) { if (v.closed) fn(v.closed); else v.end=fn },
        write(bytes) {
          if (v.closed) throw new Error('terminal_detached')
          const text=decoder.write(bytes)
          let out=''
          for (const ch of text) {
            if (ch==='\n' && previousCR) { previousCR=false; continue }
            previousCR=ch==='\r'
            if (ch==='\r' || ch==='\n') { t.line=''; out+='\r\n'+prompt }
            else if (ch==='\b' || ch==='\x7f') {
              if (t.line) {
                const last=[...graphemes.segment(t.line)].at(-1)
                t.line=t.line.slice(0,last.index)
                out+='\r\x1b[2K'+line(t)
              }
            } else { t.line+=ch; out+=ch }
          }
          print(t,out)
        },
        // The echo device issues no terminal queries. Never echo their replies
        // back as live user input; that could feed a query/response loop.
        writeAutomatic() { if (v.closed) throw new Error('terminal_detached') },
        resize(c,r) {
          if (v.closed) throw new Error('terminal_detached')
          t.cols=c; t.rows=r; print(t,'\r\n'+c+' × '+r+'\r\n'+line(t))
        },
        consumed() {},
        detach() { finish(t,v,{reason:'detached'}) }
      }
    },
    async kill(handle) {
      const t=lookup(handle)
      live.delete(handle)
      for (const v of [...t.views]) finish(t,v,{reason:'ended',exitCode:0})
    }
  }
}
