// What a test may know about time. A busy machine is slow, and slow is not wrong.
//
// STUCK is the one limit for work of other programs that has to come. It proves nothing and
// is never awaited in full by a test that passes; it only ends a run that hangs. One setting
// for all of them: MURCOTT_TEST_STUCK_SECONDS.
const seconds=Number(process.env.MURCOTT_TEST_STUCK_SECONDS || 300)
if(!(seconds>0 && seconds<=86400)) throw Error('MURCOTT_TEST_STUCK_SECONDS must be a number of seconds')
export const STUCK=seconds*1000
export const STUCK_ENV={MURCOTT_TEST_STUCK_SECONDS:String(seconds)}

export async function until(f,why=String(f)) {
  for(const end=performance.now()+STUCK;;) {
    if(await f()) return
    if(performance.now()>end) throw Error('condition not reached: '+why)
    await new Promise(r=>setTimeout(r,40))
  }
}
// Stands for core/after.mjs. Nothing is ever over until the test rings, so a deadline of the
// product is tested by its length and its effect and not by waiting for it.
export function handTimer() {
  const running=new Set()
  return {
    after(ms,over) {const e={ms,over};running.add(e);return ()=>running.delete(e)},
    lengths:()=>[...running].map(e=>e.ms),
    ring(ms) {const due=[...running].filter(e=>e.ms===ms);for(const e of due) {running.delete(e);e.over()};return due.length}
  }
}
// Time this process itself worked. Others on the machine do not count.
export function worked() {const from=process.cpuUsage();return ()=>{const u=process.cpuUsage(from);return (u.user+u.system)/1000}}
