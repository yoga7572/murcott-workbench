// BoardHerdrHost for Alma's board engine. Only terminals started by THIS board host are visible.
// Never send a task to an existing tab or either of the person's running conversations.
import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { basename, delimiter, isAbsolute, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { personsOwn, without } from '../terminal/without.mjs'
import { pathOf } from '../agent/cli.mjs'

const prefix = 'murboard-'
const labelOf = h => h.label.replace(/^murboard-(claude|codex)-/, '')
const botOf = h => /^murboard-(claude|codex)-[a-f0-9]{32}$/.exec(h.label)?.[1]
const paneOf = h => [labelOf(h), h.address, h.created].join('.')
const statusOf = fact => fact.failed ? 'error' : fact.idle ? 'idle' : fact.status || 'unknown'

export function boardHost({ backend, places, env, confirm, namespace }) {
  const local = () => places().filter(p => isAbsolute(p.root) && p.id && !p.connectionId)
  const handles = new Map()
  const listeners = new Set()
  let online = false, panes = [], refreshing
  const send = m => { for (const fn of listeners) fn(m) }
  const tag = namespace.slice(0, 12)
  async function scan() {
    if (!backend) return false
    try {
      const next = new Map()
      const found = (await backend.list()).filter(h => botOf(h) && labelOf(h).startsWith(tag))
      for (const h of found) {
        const fact = await backend.inspect(h)
        if (fact.alive === null) throw Error('Herdr could not check a terminal.')
        if (fact.alive) next.set(paneOf(h), { h, fact })
      }
      const fresh = [...next].map(([pane_id,{ h, fact }]) => ({
        pane_id, agent: botOf(h), agent_status: statusOf(fact)
      }))
      const previous = panes
      panes = fresh
      handles.clear()
      for (const [id,row] of next) handles.set(id, row.h)
      online = true
      for (const pane of fresh) {
        const was = previous.find(p => p.pane_id === pane.pane_id)
        if (was && was.agent_status !== pane.agent_status) send({type:'status',change:{
          pane_id:pane.pane_id, from:was.agent_status,to:pane.agent_status
        }})
      }
      if (JSON.stringify(fresh) !== JSON.stringify(previous)) send({type:'snapshot'})
      return true
    } catch { online = false; return false }
  }
  const refresh = () => refreshing ??= scan().finally(() => { refreshing = null })
  const snapshot = () => ({ panes, workspaces: local().map(p => ({
    workspace_id:p.id, label:basename(p.root), folder:p.root
  })) })
  async function start({text,agent,cwd,workspace,pane,title}) {
    if (pane) {
      if (!await refresh() || !handles.has(pane)) throw Error('This card’s terminal is not available.')
      const h = handles.get(pane)
      if (!await confirm({text,agent:botOf(h),title:'Follow up',pane})) throw Error('Cancelled')
      await backend.send(h,text)
      return {pane_id:pane,agent:botOf(h)}
    }
    if (agent !== 'codex' && agent !== 'claude') throw Error('Choose Codex or Claude for this card.')
    const project = local().find(p => (!workspace || p.id === workspace) && (!cwd || p.root === cwd))
    if (!project || (!workspace && !cwd)) throw Error('Choose an open local project first.')
    const path = await pathOf({env})
    const program = path.split(delimiter).filter(isAbsolute).map(dir=>join(dir,agent)).find(file=>{
      try { accessSync(file,constants.X_OK);return statSync(file).isFile() } catch {return false}
    })
    if (!program) throw Error(agent+' is not installed on this computer.')
    const directory = realpathSync(project.root), before = statSync(directory)
    const executable = realpathSync(program)
    if (!await confirm({text,agent,cwd:directory,title,executable})) throw Error('Cancelled')
    const now = statSync(project.root)
    if (!local().some(p=>p.id===project.id && p.root===project.root) ||
        realpathSync(project.root) !== directory || now.dev!==before.dev || now.ino!==before.ino ||
        realpathSync(program)!==executable) throw Error('The project or CLI changed. Check it before starting.')
    const {base,unset} = personsOwn(env)
    const label = prefix+agent+'-'+tag+randomBytes(10).toString('hex')
    const handle = await backend.create({label, name:label, cwd:project.root, env:{...base,PATH:path},
      argv:without(unset,[program,'--',text],project.root)})
    const id = paneOf(handle)
    handles.set(id,handle)
    panes = [...panes.filter(p=>p.pane_id!==id),{pane_id:id,agent,agent_status:'working'}]
    return {pane_id:id,agent,workspace:basename(project.root),workspace_id:project.id}
  }
  return {
    online:()=>online, ensureOnline:refresh, snapshot, start,
    join(fn) { listeners.add(fn); return ()=>listeners.delete(fn) },
    // Raw screen text is not an acceptance result.
    async lastReply(){ return null },
    async output(pane) {
      if (!await refresh() || !handles.has(pane)) throw Error('This card’s terminal is no longer available.')
      const screen = await backend.read(handles.get(pane))
      return {text:screen.text.slice(-48000),complete:screen.complete && screen.text.length<=48000}
    },
    mainThread:()=>null
  }
}
