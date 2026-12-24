// A page as wide as the editor tab: the candidate's diff, a counterexample on a line. The file it
// opens ({task,cand}) only says what to show; the diff and every write go through the worker.
type Line = { k: string; o: number | null; n: number | null; t: string }
type Any = Record<string, any>
declare const orca: Any
const root = document.getElementById('root')!
const el = (tag: string, text = '', style = ''): HTMLElement => { const e = document.createElement(tag); e.textContent = text; e.style.cssText = style; return e }
document.body.style.cssText = 'margin:0;font:13px system-ui;background:var(--orca-background);color:var(--orca-foreground)'

async function show(): Promise<void> {
  const doc = await orca.document.get()
  const { task, cand } = JSON.parse(doc.content.text)
  const d: Any = await orca.plugin.request('ledger.diff', { task, cand })
  root.replaceChildren(el('div', `Murcott 審查 ${task} · ${String(cand).slice(0, 7)}`, 'padding:10px 14px;font-weight:600'))
  for (const f of d.files) {
    root.append(el('div', f.path, 'padding:6px 14px;background:var(--orca-muted);font-family:monospace'))
    for (const h of f.hunks ?? []) for (const l of (h.lines ?? []) as Line[]) {
      const add = l.k === '+', del = l.k === '-', n = l.n ?? l.o
      const row = el('div', `${String(l.o ?? '').padStart(4)} ${String(l.n ?? '').padStart(4)} ${l.k} ${l.t}`,
        `white-space:pre;font-family:monospace;padding:1px 14px;cursor:pointer;background:${add ? 'rgba(46,160,67,.18)' : del ? 'rgba(248,81,73,.18)' : 'transparent'}`)
      row.dataset.line = `${f.path}:${n}`
      row.onclick = () => {
        const box = el('div', '', 'display:flex;gap:8px;padding:8px 14px'), t = document.createElement('input'), b = el('button', '退回並重做')
        t.placeholder = `${f.path}:${n} 的反例`; t.style.flex = '1'
        b.onclick = async () => {
          try { await orca.plugin.request('ledger.sendBack', { task, cand, text: t.value, path: f.path, ...(l.n ? { line: l.n } : {}), redo: 'claude' }); box.replaceChildren(el('b', '已寫進帳本：退回，已派下一輪')) }
          catch (e) { box.append(el('span', String((e as Error).message))) }
        }
        box.append(t, b); row.after(box); t.focus()
      }
      root.append(row)
    }
  }
}
show().catch((e) => { root.textContent = String(e.message); console.error(e) })
