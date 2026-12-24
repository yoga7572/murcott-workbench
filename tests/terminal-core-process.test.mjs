import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync } from 'node:fs'
import net from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openTerminals } from '../core/terminal/attach.mjs'
import { ensureCore,outcome,stopCore } from '../core/terminal/core-process.mjs'
import { coreSocket } from '../core/terminal/herdr.mjs'
import { STUCK,until } from './patience.mjs'

const here=p=>fileURLToPath(new URL(p,import.meta.url))
const bin=process.env.MURCOTT_HERDR_CORE
const reach=socket=>new Promise(yes=>{
  const s=net.createConnection({path:socket})
  s.once('connect',()=>{s.destroy();yes(true)});s.once('error',()=>yes(false))
})
const pidOf=async socket=>(await coreSocket(socket).call('server.status')).pid
// Every folder a Core uses is scratch, the home with its shell profile too. The path is
// short, because sockets live in it.
function place(t) {
  const root=realpathSync(mkdtempSync('/tmp/mcp-')),dir=n=>join(root,n)
  for(const d of ['home','state','config','tmp']) mkdirSync(dir(d),{mode:0o700})
  writeFileSync(dir('home/.zprofile'),'export MCP_PROFILE=read\n')
  const env={HOME:dir('home'),USER:process.env.USER,SHELL:'/bin/zsh',PATH:'/usr/bin:/bin',TMPDIR:dir('tmp'),
    XDG_STATE_HOME:dir('state'),XDG_CONFIG_HOME:dir('config')}
  const session='test-'+randomBytes(3).toString('hex'),used=new Set([session])
  t.after(async()=>{
    rmSync(dir('config/herdr-core'),{recursive:true,force:true})
    try {if(bin) for(const s of used) await stopCore({bin,session:s,env})} finally {rmSync(root,{recursive:true,force:true})}
  })
  return {root,env,session,used,opts:{bin,session,env}}
}

// --- without a backend

const real=JSON.parse(readFileSync(here('./terminal-fixtures/core-server-output.json'),'utf8'))
const cameTo=({code,stdout,stderr})=>outcome(code ? Object.assign(Error('Command failed'),{code}) : null,stdout,stderr)

test('what the backend prints: results, and errors a person can read',()=>{
  assert.equal(cameTo(real.status).pid,77505);assert.equal(cameTo(real.stop).stopped,true)
  const e=cameTo(real.unwritable);assert.equal(e.kind,'core_failed')
  assert.match(e.message,/cannot start core: Permission denied.*check the core log/)
  assert.match(cameTo(real.too_long).message,/too long here \(243 bytes; this system allows 103\)/)
  for(const stdout of ['','null','"text"','{"pid":']) assert.equal(outcome(null,stdout,'').kind,'core_failed')
  assert.match(outcome(Object.assign(Error('x'),{code:9}),'','plain words\n').message,/plain words/)
  assert.equal(outcome(Object.assign(Error('x'),{killed:true}),'','').kind,'core_timeout')
})

test('no executable, one that hangs, one that fails, one that lies',{timeout:STUCK},async t=>{
  const {root,opts}=place(t),script=(name,text,mode=0o755)=>{const p=join(root,name);writeFileSync(p,'#!/bin/sh\n'+text);chmodSync(p,mode);return p}
  const t0={...opts,timeoutMs:20000}
  await assert.rejects(ensureCore({...t0,bin:join(root,'absent')}),{kind:'core_missing',message:/absent/})
  await assert.rejects(ensureCore({...t0,bin:script('plain','',0o644)}),{kind:'core_missing'})
  await assert.rejects(ensureCore({...t0,timeoutMs:300,bin:script('hangs','exec sleep 60\n')}),{kind:'core_timeout'})
  await assert.rejects(ensureCore({...t0,bin:script('fails','echo broken >&2; exit 4\n')}),{kind:'core_failed',message:/broken/})
  await assert.rejects(ensureCore({...t0,bin:script('lies',`echo '{"pid":1}'\n`)}),{kind:'core_failed',message:/another session/})
  assert.equal(await stopCore({...t0,bin:join(root,'absent')}),false,'nothing runs, so nothing is asked')
})

test('the command gets the given environment, this session, and no socket of others',{timeout:STUCK},async t=>{
  const {root,opts,session}=place(t),bin=join(root,'tells')
  writeFileSync(bin,'#!/bin/sh\necho "$* / $HC_SESSION / ${HC_SOCKET-none} / $EXTRA" >&2; exit 1\n');chmodSync(bin,0o755)
  await assert.rejects(ensureCore({...opts,bin,env:{...opts.env,HC_SOCKET:'/elsewhere.sock',HC_SESSION:'other',EXTRA:'kept'}}),
    e=>e.message.includes(`server status --json / ${session} / none / kept`))
  for(const session of ['','  ','a/b','..','.']) await assert.rejects(ensureCore({...opts,bin,session}),{kind:'core_failed',message:/session name/})
})

test('something that listens there and says nothing is not waited for forever',{timeout:STUCK},async t=>{
  const {opts,env,session}=place(t),dir=join(env.XDG_STATE_HOME,'herdr-core',session),socket=join(dir,session+'.sock')
  mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'core.lock'),socket)
  const open=new Set(),server=net.createServer(c=>{open.add(c);c.on('error',()=>{})})
  await new Promise(r=>server.listen(socket,r))
  try {await assert.rejects(ensureCore({...opts,bin:'/usr/bin/false',timeoutMs:300}),{kind:'core_timeout'})}
  finally {for(const c of open) c.destroy();await new Promise(r=>server.close(r))}
})

// --- against the real backend

test('real Core: started once, found again, used, stopped',{skip:!bin,timeout:STUCK},async t=>{
  const {opts,env,session}=place(t)
  const {socket,started}=await ensureCore(opts),pid=await pidOf(socket)
  assert.equal(started,true);assert.ok(await reach(socket))
  assert.equal(socket,join(env.XDG_STATE_HOME,'herdr-core',session,session+'.sock'))
  t.diagnostic(`socket path: ${Buffer.byteLength(socket)} bytes`)
  assert.deepEqual(await ensureCore(opts),{socket,started:false});assert.equal(await pidOf(socket),pid)

  const crate=here('../shell/term'),bridge=process.env.MURCOTT_TERM_BIN || join(crate,'target/debug/murcott-term')
  if(!process.env.MURCOTT_TERM_BIN) execFileSync('cargo',['build','--offline','--quiet'],{cwd:crate,stdio:'inherit'})
  const terminals=openTerminals({socket,bridge}),{handle}=await terminals.create({cwd:env.HOME,argv:['/bin/sh'],cols:80,rows:24,labels:{}})
  const stream=await terminals.attach(handle,{cols:80,rows:24,history:0});let text='',closed
  stream.onData(b=>{text+=Buffer.from(b);stream.consumed(b.length)});stream.onClose(why=>{closed=why})
  stream.write(Buffer.from(`printf 'EN%s' "D:$MCP_PROFILE:$HOME:"\r`))
  await until(()=>text.includes(`END:read:${env.HOME}:`),'the login shell\'s own settings in a terminal')

  assert.equal(await stopCore(opts),true);assert.equal(await reach(socket),false);assert.equal(await stopCore(opts),false)
  await until(()=>closed,'the stream to close');t.diagnostic('stream after stopCore: '+JSON.stringify(closed))
  assert.ok(existsSync(join(env.XDG_STATE_HOME,'herdr-core',session,'core.lock')),'a Core that ended leaves its address behind')
  const again=await ensureCore(opts);assert.equal(again.started,true);assert.notEqual(await pidOf(again.socket),pid)
})

test('real Core: two hosts at once get the same one',{skip:!bin,timeout:STUCK},async t=>{
  const {opts}=place(t),all=await Promise.all([1,2,3,4].map(()=>ensureCore(opts)))
  assert.equal(new Set(all.map(r=>r.socket)).size,1)
  t.diagnostic('started: '+all.map(r=>r.started).join())
  const lock=readFileSync(join(opts.env.XDG_STATE_HOME,'herdr-core',opts.session,'core.lock'),'utf8');assert.equal(lock,all[0].socket)
})

test('real Core: a socket shared through the config file is refused, and not stopped',{skip:!bin,timeout:STUCK},async t=>{
  const {root,opts,used}=place(t),conf=join(root,'config/herdr-core'),shared=join(root,'shared.sock'),mine=opts.session+'-b';used.add(mine)
  const own=await ensureCore({...opts,session:mine}) // started before the line was there
  mkdirSync(conf);writeFileSync(join(conf,'config.toml'),`socket = "${shared}"\n`)
  const first=await ensureCore(opts);assert.equal(first.socket,shared);const pid=await pidOf(shared)
  await assert.rejects(ensureCore({...opts,session:opts.session+'-c'}),{kind:'core_failed',message:/another session/})
  assert.deepEqual(await ensureCore({...opts,session:mine}),{socket:own.socket,started:false})
  await assert.rejects(stopCore({...opts,session:mine}),{kind:'core_failed',message:/another session/})
  assert.equal(await pidOf(shared),pid,'the other session goes on')
  assert.equal(await stopCore(opts),true)
})

test('real Core: when it cannot start, its own words come through',{skip:!bin,timeout:STUCK},async t=>{
  const {opts,env}=place(t);chmodSync(env.XDG_STATE_HOME,0o500)
  try {await assert.rejects(ensureCore(opts),{kind:'core_failed',message:/Permission denied/})} finally {chmodSync(env.XDG_STATE_HOME,0o700)}
})
