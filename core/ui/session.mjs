import { hash,secret } from '../host-store.mjs'

const COOKIE='murcott_session'
const MINUTES=5
// The first code is printed at start. A signed-in client can ask for one more code
// per device. Codes work once; codes and sessions live in memory only, so a
// restart signs everyone out.
export function openSessions({clock=Date.now}={}) {
  const first=secret(), codes=new Map([[hash(first),Infinity]]), live=new Set()
  return {code:first,
    invite() {
      for(const [k,until] of codes) if(until<=clock()) codes.delete(k)
      const code=secret(), until=clock()+MINUTES*60000
      codes.set(hash(code),until)
      return {code,until}
    },
    login(given) {
      if(typeof given!=='string') return null
      const k=hash(given), until=codes.get(k)
      codes.delete(k)
      if(until===undefined || until<=clock()) return null
      const token=secret();live.add(hash(token))
      return COOKIE+'='+token+'; Path=/ui; HttpOnly; SameSite=Strict'
    },
    valid(header='') {
      return header.split(';').some(part=>{
        const [k,v]=part.trim().split('=')
        return k===COOKIE && !!v && live.has(hash(v))
      })
    }}
}
