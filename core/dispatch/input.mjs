// Owned bootstrap only. All *writing* clients of this dedicated input path must
// cooperate (observers may attach read-only). Do not infer the absence of another
// operator from terminal.get/status, screen text or time since last keystroke.
export function inputGate({exclusiveController}={}) {
  if(exclusiveController!==true)throw Error('exclusive input authority is not established')
  const seats=new Map()
  const key=s=>{
    if(!s || ![s.project,s.machine,s.seat].every(x=>typeof x==='string' && x.length))throw Error('bound seat scope required')
    return JSON.stringify([s.machine,s.seat])
  }
  function acquire(scope,kind) {
    const k=key(scope)
    if(seats.has(k))throw Error('input already held')
    const marker={kind};seats.set(k,marker)
    return {exclusive:true,assertClear:()=>seats.get(k)===marker && kind==='dispatch',
      release(){if(seats.get(k)===marker) seats.delete(k)}}
  }
  return {lease:scope=>acquire(scope,'dispatch'),
    // Call BEFORE starting a draft, approval dialog or interactive write. On
    // conflict let the person decide later; never type ahead in either direction.
    holdHuman:scope=>acquire(scope,'human')}
}
