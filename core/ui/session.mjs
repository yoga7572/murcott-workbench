import { timingSafeEqual } from 'node:crypto'
import { hash,secret } from '../host-store.mjs'

const COOKIE='murcott_session'
// One browser code per start, sessions in memory only: a restart signs everyone out.
export function openSessions() {
  let code=secret()
  const first=code, live=new Set()
  return {code:first,
    login(given) {
      if(code===null || typeof given!=='string' ||
        !timingSafeEqual(Buffer.from(hash(given)),Buffer.from(hash(code)))) return null
      code=null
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
