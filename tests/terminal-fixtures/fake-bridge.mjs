// Speaks shell/term/BRIDGE.md without a Core. The address says how a terminal behaves:
//   t1  greets with this process's id, one byte per write, then repeats typed bytes and
//       writes down every other frame as <kind:hex>
//   t2  prints 1,000,000 bytes, never more than the window ahead of CREDIT, then ends with 3
//   t3  is not there
//   t4  takes the whole bridge down when typed at
//   t5  sends its reply, output and end in one write
//   t6  sends a length no frame can have
const WINDOW=256*1024,TOTAL=1000000
const [flag,socket,command]=process.argv.slice(2)
if(flag!=='--socket' || !socket || command!=='bridge' || process.argv.length!==5) process.exit(2)
const frame=(channel,kind,payload)=>{
  const p=Buffer.from(payload),h=Buffer.alloc(9)
  h.writeUInt32LE(channel);h[4]=kind;h.writeUInt32LE(p.length,5)
  return Buffer.concat([h,p])
}
const say=(...a)=>process.stdout.write(frame(...a))
const terminals=new Map()
function flood(channel,t) {
  while(t.credit>0 && t.sent<TOTAL) {
    const n=Math.min(16384,t.credit,TOTAL-t.sent)
    say(channel,0,Buffer.alloc(n,97+channel));t.sent+=n;t.credit-=n
  }
  if(t.sent===TOTAL) {say(channel,2,'{"reason":"ended","detail":"exited","exit_code":3,"signal":null}');terminals.delete(channel)}
}
function take(channel,kind,payload) {
  if(kind===16) {
    const r=JSON.parse(payload),t={address:r.terminal,credit:WINDOW,sent:0}
    if(r.terminal==='t3') return say(channel,18,'{"kind":"not_found","message":"no such terminal"}')
    if(r.terminal==='t5') return process.stdout.write(Buffer.concat([frame(channel,17,'{}'),frame(channel,0,'last words'),
      frame(channel,2,'{"reason":"ended","detail":"killed","exit_code":null,"signal":15}')]))
    terminals.set(channel,t);say(channel,17,'{}')
    if(r.terminal==='t1') for(const b of frame(channel,0,`pid=${process.pid} ${JSON.stringify(r)};`)) process.stdout.write(Buffer.from([b]))
    if(r.terminal==='t2') flood(channel,t)
    if(r.terminal==='t6') process.stdout.write(Buffer.from([channel,0,0,0,0,255,255,255,255]))
    return
  }
  const t=terminals.get(channel)
  if(!t) return
  if(kind===2) {terminals.delete(channel);say(channel,2,'{"reason":"detached"}')}
  else if(t.address==='t4' && kind===0) process.exit(7)
  else if(t.address==='t2' && kind===1) {t.credit+=payload.readUInt32LE();flood(channel,t)}
  else if(t.address==='t1') say(channel,0,kind===0 ? payload : `<${kind}:${payload.toString('hex')}>`)
}
let rest=Buffer.alloc(0)
process.stdin.on('data',chunk=>{
  rest=Buffer.concat([rest,chunk])
  while(rest.length>=9 && rest.length>=9+rest.readUInt32LE(5)) {
    const end=9+rest.readUInt32LE(5),f=rest.subarray(0,end)
    rest=rest.subarray(end);take(f.readUInt32LE(),f[4],f.subarray(9))
  }
})
process.stdin.on('end',()=>process.exit(0))
