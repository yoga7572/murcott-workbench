import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { ENV_PREFIX as E, PRODUCT_COMMAND as CLI } from '../../mods/workbench/product.mjs'

const bin=fileURLToPath(new URL('./bin/',import.meta.url))
const ok=(v,m)=>{if(!v)throw Error(m)}
const signedInt=n=>Number.isSafeInteger(n) && n>=0
const envKey=s=>E+'_'+s
export const facts=(t,r)=>t?.state==='live' && t.foreground?.name===r.foreground &&
  t.foreground.cwd===r.tree.cwd && Array.isArray(t.foreground.argv) &&
  r.foregroundArgv.every((v,i)=>v===t.foreground.argv[i])
export const same=(t,a)=>t && t.address===a.address && t.created_ms===a.created &&
  t.labels?.murcott_dispatch===a.nonce
export async function runAttempt(core,a,env,live,lease) {
  const r=a.r,get=a=>core.call('terminal.get',{terminal:a.address})
  let held=null
  try {
    await live(r,env)
    held=await lease({machine:r.machine,seat:r.seat,ref:r.ref,task:r.task,project:r.project})
    ok(held?.exclusive===true && typeof held.assertClear==='function' &&
      typeof held.release==='function' && await held.assertClear()===true,'input is not exclusively clear')
    const seatEnv={...env,PATH:(r.bin??bin)+':'+r.path,[envKey('MACHINE')]:r.machine}
    if(r.tree.role==='dev') {
      Object.assign(seatEnv,{[envKey('WORKTREE')]:r.tree.cwd,[envKey('BRANCH')]:r.tree.branch,
        [envKey('META')]:r.tree.meta})
    }
    const t=await core.call('terminal.run',{argv:r.argv,cwd:r.tree.cwd,name:'mc-'+a.nonce.slice(0,24),
      ...(r.machine==='local'?{}:{on:r.machine}),labels:{murcott_dispatch:a.nonce},env:seatEnv,
      no_parent:true,no_notify:true,wait:false,keep:false})
    const rx=r.machine==='local'?/^t[0-9]+$/:new RegExp('^'+r.machine+'/t[0-9]+$')
    ok(rx.test(t.address) && signedInt(t.created_ms) && t.labels?.murcott_dispatch===a.nonce,'unexpected terminal identity')
    a.address=t.address;a.created=t.created_ms;a.health='starting'
    ok(t.state==='live' && !t.template && !t.first_message && t.cwd===r.tree.cwd &&
      JSON.stringify(t.argv)===JSON.stringify(r.argv),'unexpected terminal launch')
    // A foreground may appear after run. Never type into a shell during startup.
    const until=Date.now()+Math.min(5000,r.timeout*1000)
    let before
    do {
      before=await get(a);ok(same(before,a) && before.state==='live','terminal exited or replaced')
      if(facts(before,r)) a.cli=true
      if(facts(before,r) && before.reported===true && before.status?.state==='idle') break
      ok(!['blocked','error','working'].includes(before.status?.state),'terminal not ready')
      if(Date.now()>=until)throw Error('CLI or idle status unverified')
      await sleep(40)
    } while(true)
    a.cli=true;a.health='live'
    await live(r,env)
    ok(await held.assertClear()===true,'human draft or approval pending')
    before=await get(a)
    ok(same(before,a) && facts(before,r) && before.reported===true &&
      before.status?.state==='idle' && signedInt(before.turn),'terminal changed before send')
    const sent=await core.call('terminal.send',{terminal:a.address,if:'idle',force:false,
      text:'任务包 '+JSON.stringify(a.visible)+'；读完后用 '+CLI+' 命令交件与回执。',wait:false})
    ok(signedInt(sent.turn) && sent.turn===before.turn && sent.status==='idle' &&
      [null,false,true].includes(sent.started),'ambiguous send acknowledgment')
    a.delivered=true
    async function observe() {
      try {
        const w=await core.call('terminal.wait',{terminal:a.address,timeout:r.timeout})
        const now=await get(a)
        ok(same(now,a) && facts(now,r),'terminal exited, replaced or foreground changed')
        ok(await held.assertClear()===true,'input custody lost')
        a.observed={ended:w?.ended===true,reason:w?.reason??null,turn:w?.turn??null,status:w?.status??null}
        ok(w?.terminal===a.address && w.ended===true && w.reason==='status' &&
          sent.started===true && w.turn===sent.turn+1 && now.turn===w.turn &&
          now.reported===true && now.status?.state===w.status,'unattributed turn or timeout')
        a.ended=true;a.turnStatus=w.status
        ok(w.status==='done','turn did not complete normally')
      } catch {a.turnFault=true;a.fault=a.ended?'turn_'+(a.turnStatus==='error'?'error':'not_done'):'turn_unconfirmed';a.health='exception'}
      finally {try{await held.release()}catch{a.fault='input_lease_uncertain';a.health='exception'}}
    }
    a.wait=observe()
    return a.count // exact filed packet positively signalled; NOT a completed turn/receipt
  } catch {
    a.fault='handoff_unconfirmed';a.health='exception'
    if(held?.release)try{await held.release()}catch{}
    throw Error('unconfirmed handoff; reconcile, never replay')
  }
}
