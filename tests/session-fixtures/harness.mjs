import { mutation } from "../../core/session/lib/session-lib.generated.mjs"
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture } from '../seat-fixtures/driver.mjs'
import { createSessions } from '../../core/session/journal.mjs'

export function harness(t) {
  const root = mkdtempSync(join(tmpdir(),'session-test-')), db = join(root,'journal.db')
  const x = fixture(t)
  let n = 0, sessions
  const names = new Map([['a','session-a'],['b','session-b']])
  const options = {db,driver:x.d,clock:() => 100,ids:() => 'fixture-'+ ++n,
    sessionOf:k => names.get(k) ?? null,seatOf:id => [...names].find(p => p[1] === id)?.[0] ?? null,
    describeSession:() => ({workspaceId:'workspace-1',agent:'claude'})}
  const open = () => { sessions = createSessions(options); sessions.sync() }
  open()
  t.after(() => { sessions.close(); rmSync(root,{recursive:true,force:true}) })
  const hook = async (name,fields = {},seat = 'a') => { x.put(name,fields,seat); await x.tick() }
  return {x,db,names,options,open,hook,get j() { return sessions }}
}

export function sendRequest(id,op,fence,text,more = {}) {
  const fields = {body:{kind:'message',role:'user',blocks:[{type:'text',text}]},...more}
  return {envelope:{sessionId:id,clientOperationId:op,expectedRuntimeFence:fence,
    payloadFingerprint:mutation.structuredAgentSessionPayloadFingerprint({method:'agentSession.send',sessionId:id,fields})},...fields}
}
