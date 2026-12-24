import assert from 'node:assert/strict'
import { join } from 'node:path'
import { fixture as catalog } from '../bots-fixtures/catalog.mjs'
import { fixture as terminal } from '../seat-fixtures/driver.mjs'
import { post } from '../rooms-fixtures/seats.mjs'
import * as lib from '../../core/rooms/lib/rooms-lib.generated.mjs'
import { createRoomService } from '../../core/rooms/service.mjs'
import { createRoomSeats } from '../../core/rooms/seats.mjs'

// Three durable services. Only opening/observing the terminal and publishing
// hook inputs are simulated. No real CLI, sleeping or generated transcripts.
export async function host(t) {
  const clean = [], scope = {after:f => clean.unshift(f)}
  t.after(async () => {
    const errors = []
    for (const f of clean) try { await f() } catch (e) { errors.push(e) }
    if (errors.length) throw new AggregateError(errors,'fixture cleanup')
  })
  const c = catalog(scope), f = terminal(scope), opens = [], blocked = new Set(), missing = new Set()
  let bots = c.open(), rooms, bridge, intercept, seq = 0
  const members = [bots.create({name:'Aster',agent:'claude'}),bots.create({name:'Birch',agent:'codex'})]
  async function start() {
    bridge = createRoomSeats({db:join(c.dir,'bridge.db'),driver:f.d,roster:bots.roster,clock:c.deps.clock,
      placeOf:groupId => {
        const ws = rooms.read({groupId}).group.folderWorkspaceId
        return bots.homes.pathOf(ws) ? ws : null
      },
      openSeat(spec) {
        opens.push(spec)
        if (missing.has(spec.agent)) throw Object.assign(Error('unavailable here'),{code:'agent_not_installed'})
        const id = 'room-tab-' + opens.length
        f.add(id)
        if (blocked.has(spec.title)) Object.assign(f.states.get(id),{idle:false,status:'blocked'})
        else f.put('SessionStart',{},id)
        return id
      }})
    rooms = createRoomService({lib,db:join(c.dir,'rooms.db'),homes:bots.homes,roster:bots.roster,
      seats:{...bridge, subscribe:cb => bridge.subscribe(e => intercept ? intercept(e,cb) : cb(e))},
      emit:() => {},clock:c.deps.clock,ids:c.deps.ids})
    await rooms.ready
  }
  async function stop() { try { await rooms?.close() } finally { await bridge?.close() } }
  scope.after(stop)
  await start()
  const group = await rooms.create({name:'Reading room',botIds:members.map(m => m.id)})
  const read = (q={}) => rooms.read({groupId:group.id,...q}).messages
  const send = (text,extra) => post(rooms,group,++seq,text,extra)
  async function tick() { assert.deepEqual(await f.tick(),{warnings:[]}) }
  async function settle() { await tick(); await bridge.replay() }
  function answer(id,text,pid,extra = false) {
    const row = f.rows(id).find(r => r.status === 'sent')
    if (!extra) assert.ok(row,'fixture needs a sent row')
    f.put('UserPromptSubmit',{prompt_id:pid,prompt:extra ? '<task-notification>finished' : row.body},id)
    f.put('Stop',{prompt_id:pid,last_assistant_message:text},id)
    Object.assign(f.states.get(id),{idle:true,status:'idle'})
  }
  return { f,members,group,opens,blocked,missing,read,send,tick,settle,answer,
    get rooms() { return rooms }, replay:() => bridge.replay(), intercept:fn => { intercept = fn },
    async restart() { await stop(); f.restart(); c.close(); bots = c.open(); intercept = undefined; await start() } }
}
